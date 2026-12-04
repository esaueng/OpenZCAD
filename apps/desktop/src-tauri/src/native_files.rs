use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::path::Path;

pub(crate) const MAX_NATIVE_FILE_BYTES: u64 = 50 * 1024 * 1024;
const IMPORT_LIMIT_ERROR: &str = "The selected file exceeds the 50 MB desktop safety limit.";
#[cfg(unix)]
const IMPORT_CHANGED_ERROR: &str = "The selected file changed. Choose it again.";

pub(crate) fn read_cad_bytes(path: &Path) -> Result<Vec<u8>, String> {
    read_cad_bytes_with(path, |file| read_capped(file, MAX_NATIVE_FILE_BYTES))
}

fn read_cad_bytes_with(
    path: &Path,
    read_contents: impl FnOnce(&File) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let file = open_import(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !is_regular_import(&metadata) {
        return Err("Choose a regular CAD file.".to_string());
    }
    if metadata.len() > MAX_NATIVE_FILE_BYTES {
        return Err(IMPORT_LIMIT_ERROR.to_string());
    }

    let bytes = read_contents(&file)?;
    #[cfg(unix)]
    verify_selection(path, &metadata)?;
    Ok(bytes)
}

fn read_capped(reader: impl Read, max_bytes: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(IMPORT_LIMIT_ERROR.to_string());
    }
    Ok(bytes)
}

fn is_regular_import(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;

        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_file()
}

#[cfg(unix)]
fn open_import(path: &Path) -> io::Result<File> {
    use rustix::fs::{open, Mode, OFlags};

    // NONBLOCK allows the handle's metadata check to reject a FIFO promptly.
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    Ok(open(path, flags, Mode::empty())?.into())
}

#[cfg(unix)]
fn verify_selection(path: &Path, opened: &Metadata) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;

    let unchanged = std::fs::symlink_metadata(path).is_ok_and(|current| {
        current.is_file() && (current.dev(), current.ino()) == (opened.dev(), opened.ino())
    });
    if !unchanged {
        return Err(IMPORT_CHANGED_ERROR.to_string());
    }
    Ok(())
}

#[cfg(windows)]
fn open_import(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;

    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_SHARE_READ: u32 = 0x0000_0001;
    // Deny concurrent write and delete access while the selected handle is in use.
    File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

#[cfg(not(any(unix, windows)))]
fn open_import(_path: &Path) -> io::Result<File> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Secure CAD file access is unavailable on this platform.",
    ))
}

#[cfg(unix)]
pub(crate) fn write_export(path: &Path, contents: &[u8]) -> Result<(), String> {
    use std::io::Write;

    let parent = path
        .parent()
        .filter(|parent| parent.is_absolute())
        .ok_or("Choose an absolute export destination.")?;
    let leaf = path.file_name().ok_or("Choose an export file name.")?;
    let directory = open_export_directory(parent)
        .map_err(|error| format!("Cannot open the selected export folder: {error}"))?;
    write_export_in(&directory, leaf, |file| file.write_all(contents))
        .map_err(|error| error.to_string())
}

#[cfg(unix)]
fn open_export_directory(path: &Path) -> io::Result<std::os::fd::OwnedFd> {
    use rustix::fs::{open, openat, Mode, OFlags};
    use std::path::Component;

    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    // Resolve aliases such as /tmp on macOS once. Walk the resolved path
    // without following any links introduced before we can pin the folder.
    let canonical = path.canonicalize()?;
    let mut components = canonical.components();
    if components.next() != Some(Component::RootDir) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // Resolve one component at a time. Each open is relative to the folder
    // already opened, so later path changes cannot redirect subsequent opens.
    let mut directory = open("/", flags, Mode::empty())?;
    for component in components {
        let Component::Normal(name) = component else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        directory = openat(&directory, name, flags, Mode::empty())?;
    }
    Ok(directory)
}

#[cfg(unix)]
fn write_export_in(
    directory: &std::os::fd::OwnedFd,
    leaf: &std::ffi::OsStr,
    write_contents: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    use rustix::fs::{
        fchmod, fsync, openat, renameat, statat, unlinkat, AtFlags, FileType, Mode, OFlags,
    };
    use rustix::io::Errno;

    let existing_permissions = match statat(directory, leaf, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(info) if FileType::from_raw_mode(info.st_mode).is_file() => {
            Some(Mode::from_raw_mode(info.st_mode & 0o777))
        }
        Ok(_) | Err(Errno::NOENT) => None,
        Err(error) => return Err(error.into()),
    };

    let mut random = [0; 16];
    getrandom::fill(&mut random)
        .map_err(|_| io::Error::other("Secure randomness is unavailable."))?;
    let temporary = format!(".openzcad-export-{:032x}.tmp", u128::from_ne_bytes(random));
    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    // New exports use the process umask. Stage replacements privately until
    // the existing file's permissions can be applied to the completed data.
    let initial_mode = if existing_permissions.is_some() {
        0o600
    } else {
        0o666
    };
    let mut file = File::from(openat(
        directory,
        temporary.as_str(),
        flags,
        Mode::from_raw_mode(initial_mode),
    )?);
    let result = (|| {
        write_contents(&mut file)?;
        if let Some(permissions) = existing_permissions {
            fchmod(&file, permissions)?;
        }
        file.sync_all()?;
        // Replacing a directory entry does not write through links or modify
        // the old inode, even when another name still refers to it.
        renameat(directory, temporary.as_str(), directory, leaf).map_err(|error| {
            io::Error::other(format!("Could not replace the existing file. {error}"))
        })
    })();
    if result.is_err() {
        let _ = unlinkat(directory, temporary.as_str(), AtFlags::empty());
    }
    result?;
    fsync(directory).map_err(|error| {
        io::Error::other(format!(
            "The export was written, but the folder could not be synced. {error}"
        ))
    })
}

#[cfg(not(unix))]
pub(crate) fn write_export(_path: &Path, _contents: &[u8]) -> Result<(), String> {
    Err("Secure CAD exports are unavailable on this platform.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn import_read_stops_after_one_byte_beyond_the_limit() {
        let mut input = Cursor::new(b"abcdefgh");
        assert_eq!(read_capped(&mut input, 4).unwrap_err(), IMPORT_LIMIT_ERROR);
        assert_eq!(input.position(), 5);
        assert_eq!(read_capped(Cursor::new(b"abcd"), 4).unwrap(), b"abcd");
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::ffi::OsStr;
        use std::fs;
        use std::io::Write;
        use std::os::unix::fs::{symlink, PermissionsExt};

        #[test]
        fn imports_a_regular_file_and_refuses_a_link() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            let link = dir.path().join("link.step");
            fs::write(&path, b"model").unwrap();
            symlink(&path, &link).unwrap();
            assert_eq!(read_cad_bytes(&path).unwrap(), b"model");
            assert!(read_cad_bytes(&link).is_err());
        }

        #[test]
        fn import_refuses_a_changed_selection() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            fs::write(&path, b"model").unwrap();
            let result = read_cad_bytes_with(&path, |opened| {
                fs::rename(&path, dir.path().join("old.step")).unwrap();
                fs::write(&path, b"new version").unwrap();
                let bytes = read_capped(opened, MAX_NATIVE_FILE_BYTES)?;
                assert_eq!(bytes, b"model");
                Ok(bytes)
            });
            assert_eq!(result.unwrap_err(), IMPORT_CHANGED_ERROR);
        }

        #[test]
        fn export_creates_and_replaces_a_regular_file() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            write_export(&path, b"model").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o664)).unwrap();
            write_export(&path, b"update").unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"update");
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o664
            );
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }

        #[test]
        fn new_export_follows_umask() {
            use std::process::Command;

            // The umask is process-wide. Run this check in a child so other
            // tests can keep creating files in parallel with their usual mask.
            const CHILD: &str = "OPENZCAD_TEST_EXPORT_UMASK_CHILD";
            if std::env::var_os(CHILD).is_none() {
                let output = Command::new("sh")
                    .args(["-c", "umask 002; exec \"$@\"", "openzcad-test"])
                    .arg(std::env::current_exe().unwrap())
                    .arg("new_export_follows_umask")
                    .env(CHILD, "1")
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stdout)
                );
                return;
            }

            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            write_export(&path, b"model").unwrap();
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o664
            );
        }

        #[test]
        fn export_replaces_a_symlink_without_changing_its_target() {
            let dir = tempfile::tempdir().unwrap();
            let target = dir.path().join("original.stl");
            let destination = dir.path().join("export.stl");
            fs::write(&target, b"original").unwrap();
            symlink(&target, &destination).unwrap();

            let bytes = [0xff, 0x00];
            write_export(&destination, &bytes).unwrap();
            assert!(fs::symlink_metadata(&destination).unwrap().is_file());
            assert_eq!(fs::read(&destination).unwrap(), bytes);
            assert_eq!(fs::read(&target).unwrap(), b"original");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        }

        #[test]
        fn export_write_failure_leaves_the_destination_unchanged() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            fs::write(&path, b"original").unwrap();
            let directory = open_export_directory(dir.path()).unwrap();
            let result = write_export_in(&directory, path.file_name().unwrap(), |file| {
                file.write_all(b"partial export")?;
                Err(io::Error::other("simulated write failure"))
            });
            assert_eq!(result.unwrap_err().to_string(), "simulated write failure");
            assert_eq!(fs::read(&path).unwrap(), b"original");
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }

        #[test]
        fn export_rename_failure_reports_replacement_error_and_cleans_up() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("model.step");
            fs::create_dir(&path).unwrap();
            let error = write_export(&path, b"model").unwrap_err();
            assert!(error.starts_with("Could not replace the existing file."));
            assert!(path.is_dir());
            assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        }

        #[test]
        fn export_uses_the_open_directory_after_it_is_renamed() {
            let dir = tempfile::tempdir().unwrap();
            let selected = dir.path().join("selected");
            let renamed = dir.path().join("renamed");
            fs::create_dir(&selected).unwrap();
            let directory = open_export_directory(&selected).unwrap();
            fs::rename(&selected, &renamed).unwrap();
            fs::create_dir(&selected).unwrap();
            write_export_in(&directory, OsStr::new("model.stl"), |file| {
                file.write_all(b"model")
            })
            .unwrap();
            assert!(!selected.join("model.stl").exists());
            assert_eq!(fs::read(renamed.join("model.stl")).unwrap(), b"model");
        }

        #[test]
        fn export_accepts_a_linked_ancestor() {
            let dir = tempfile::tempdir().unwrap();
            let target = dir.path().join("target");
            let link = dir.path().join("linked-folder");
            fs::create_dir_all(target.join("nested")).unwrap();
            symlink(&target, &link).unwrap();
            write_export(&link.join("nested/model.stl"), b"model").unwrap();
            assert_eq!(fs::read(target.join("nested/model.stl")).unwrap(), b"model");
        }
    }
}
