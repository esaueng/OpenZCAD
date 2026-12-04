use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::path::Path;

pub(crate) const MAX_NATIVE_FILE_BYTES: u64 = 50 * 1024 * 1024;
const IMPORT_LIMIT_ERROR: &str = "The selected file exceeds the 50 MB desktop safety limit.";

pub(crate) fn read_cad_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let file = open_import(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !is_regular_import(&metadata) {
        return Err("Choose a regular CAD file.".to_string());
    }
    if metadata.len() > MAX_NATIVE_FILE_BYTES {
        return Err(IMPORT_LIMIT_ERROR.to_string());
    }

    let bytes = read_capped(&file, MAX_NATIVE_FILE_BYTES)?;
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
        return Err("The selected file changed. Choose it again.".to_string());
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
pub(crate) fn write_new_export(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|parent| parent.is_absolute())
        .ok_or("Choose an absolute export destination.")?;
    let leaf = path.file_name().ok_or("Choose an export file name.")?;
    let directory = open_export_directory(parent).map_err(|error| error.to_string())?;
    create_export_in(&directory, leaf, contents).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            "An entry already exists at the export destination. Choose a new file name.".to_string()
        } else {
            error.to_string()
        }
    })
}

#[cfg(unix)]
fn open_export_directory(path: &Path) -> io::Result<std::os::fd::OwnedFd> {
    use rustix::fs::{open, openat, Mode, OFlags};
    use std::path::Component;

    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut components = path.components();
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
fn create_export_in(
    directory: &std::os::fd::OwnedFd,
    leaf: &std::ffi::OsStr,
    contents: &[u8],
) -> io::Result<()> {
    use rustix::fs::{openat, Mode, OFlags};
    use std::io::Write;

    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut file = File::from(openat(directory, leaf, flags, Mode::from_raw_mode(0o666))?);
    file.write_all(contents)?;
    file.sync_all()
}

#[cfg(not(unix))]
pub(crate) fn write_new_export(_path: &Path, _contents: &[u8]) -> Result<(), String> {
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
        use std::os::unix::fs::symlink;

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
            let opened = open_import(&path).unwrap();
            let metadata = opened.metadata().unwrap();
            fs::rename(&path, dir.path().join("old.step")).unwrap();
            fs::write(&path, b"new version").unwrap();
            assert!(verify_selection(&path, &metadata).is_err());
        }

        #[test]
        fn exports_create_a_new_file_and_refuse_existing_entries() {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().canonicalize().unwrap();
            let path = root.join("model.step");
            let link = root.join("link.stl");
            write_new_export(&path, b"model").unwrap();
            symlink(&path, &link).unwrap();
            assert!(write_new_export(&path, b"update").is_err());
            assert!(write_new_export(&link, &[0xff, 0x00]).is_err());
            assert_eq!(fs::read(&path).unwrap(), b"model");
        }

        #[test]
        fn export_uses_the_open_directory_and_refuses_linked_parents() {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().canonicalize().unwrap();
            let selected = root.join("selected");
            let renamed = root.join("renamed");
            fs::create_dir(&selected).unwrap();
            let directory = open_export_directory(&selected).unwrap();
            fs::rename(&selected, &renamed).unwrap();
            fs::create_dir(&selected).unwrap();
            create_export_in(&directory, OsStr::new("model.stl"), b"model").unwrap();
            assert!(!selected.join("model.stl").exists());
            assert_eq!(fs::read(renamed.join("model.stl")).unwrap(), b"model");

            let link = root.join("linked-folder");
            symlink(&renamed, &link).unwrap();
            assert!(write_new_export(&link.join("another.stl"), b"model").is_err());
        }
    }
}
