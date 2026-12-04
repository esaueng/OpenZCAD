import type { CachedImportedStep, ImportedStepStore } from './exact-build-loop';
import type { ImportedMeshCache } from './exact-imported-mesh-cache';
import type { ImportedStepDiagnostics } from './exact-types';
import type {
  StepTranslation,
  StepTranslationKey,
  StepTranslationStore
} from './kernel-step-import';

/** The persisted-translation map key of a {@link StepTranslationKey}. */
export function stepTranslationKeyString(key: StepTranslationKey): string {
  return `${key.checksumSha256}:${key.logicalBytes}:${key.reader}`;
}

/** Bounded optional reuse of the translator's existing exact arena bytes. */
export class ImportedStepCache implements ImportedStepStore {
  private readonly entries = new Map<string, CachedImportedStep>();
  private bytes = 0;
  /**
   * Translations the device-local store held, per prefetch. Keyed by that
   * prefetch's own source map, which the build it serves carries to the
   * import builder, so a translation lives exactly as long as that build
   * can still need it and two interleaved builds never see each other's.
   */
  private readonly held = new WeakMap<
    ReadonlyMap<string, Uint8Array>,
    Map<string, StepTranslation>
  >();
  /** Keys whose held translation refused to adopt; see `trustsStoredTranslation`. */
  private readonly distrusted = new Set<string>();
  /**
   * Translations this adapter ran from the source itself, per prefetch
   * source map like `held`. Offered even under a distrusted key: the
   * distrust is of the store's copy, not of the source's own translation.
   */
  private readonly fresh = new WeakMap<
    ReadonlyMap<string, Uint8Array>,
    Map<string, StepTranslation>
  >();

  /**
   * Keys this adapter has asked the store to save: one save per key, however
   * many bodies or builds translate it before the first save lands.
   */
  private readonly saved = new Set<string>();

  constructor(
    private readonly maxBytes: number,
    readonly meshes?: ImportedMeshCache,
    /** The device-local translation store, when the host provides one. */
    readonly translations?: StepTranslationStore,
    /** Reads a source the prefetch skipped; see `recoverSource`. */
    private readonly readSource?: ImportedStepStore['recoverSource']
  ) {}

  /** Offer a translation the store held to the build that uses `sources`. */
  holdTranslation(
    sources: ReadonlyMap<string, Uint8Array>,
    key: StepTranslationKey,
    translation: StepTranslation
  ): void {
    let held = this.held.get(sources);
    if (!held) {
      held = new Map();
      this.held.set(sources, held);
    }
    held.set(stepTranslationKeyString(key), translation);
  }

  heldTranslation(
    sources: ReadonlyMap<string, Uint8Array>,
    key: StepTranslationKey
  ): StepTranslation | undefined {
    const id = stepTranslationKeyString(key);
    const fresh = this.fresh.get(sources)?.get(id);
    if (fresh) return fresh;
    // One that refused is never offered again, even to the build it was
    // held for: that build reads the source instead (`recoverSource`).
    return this.distrusted.has(id)
      ? undefined
      : this.held.get(sources)?.get(id);
  }

  translated(
    sources: ReadonlyMap<string, Uint8Array>,
    key: StepTranslationKey,
    translation: StepTranslation
  ): void {
    // The rest of this build adopts it: a multi-body import names one
    // source from every body, and an arena over the in-memory budget is not
    // kept by `store`, so each body used to translate the same bytes again.
    // Kept apart from `held` so that it is offered even after a stored
    // translation for the key refused, when the later bodies have neither
    // it nor the source bytes the first body recovered.
    const id = stepTranslationKeyString(key);
    let fresh = this.fresh.get(sources);
    if (!fresh) {
      fresh = new Map();
      this.fresh.set(sources, fresh);
    }
    fresh.set(id, translation);
    if (this.saved.has(id)) return;
    this.saved.add(id);
    // Write-behind: the store never rejects, and a lost write is a miss.
    void this.translations?.save(key, translation);
  }

  rejectedTranslation(key: StepTranslationKey): void {
    const id = stepTranslationKeyString(key);
    this.distrusted.add(id);
    this.saved.delete(id);
    void this.translations?.discard(key);
  }

  recoverSource(
    ...args: Parameters<NonNullable<ImportedStepStore['recoverSource']>>
  ): Promise<Uint8Array | undefined> {
    return this.readSource
      ? this.readSource(...args).catch(() => undefined)
      : Promise.resolve(undefined);
  }

  /**
   * Whether a prefetch may ask the store for `key`: not once a translation
   * it held for that key refused to adopt in this adapter, so the next
   * build reads and translates the source instead.
   */
  trustsStoredTranslation(key: StepTranslationKey): boolean {
    return !this.distrusted.has(stepTranslationKeyString(key));
  }

  lookup(checksum: string): CachedImportedStep | undefined {
    return this.entries.get(checksum);
  }

  store(
    checksum: string,
    document: Uint8Array,
    acceptedDeclaredIndices: number[],
    diagnostics: ImportedStepDiagnostics,
    pinned: ReadonlySet<string>
  ): 'cached' | 'budget-exceeded' | 'rejected-roots' {
    // Restoring a whole arena would also restore rejected roots. The kernel
    // preserves retired handle slots, so do not replay that geometry from a
    // cache. These imports keep the normal exact source-recovery path.
    if (diagnostics.rejections.length > 0) return 'rejected-roots';
    // Charge the backing allocation too: a tiny view must not retain an
    // arbitrarily large buffer. No serialization or copying precedes this gate.
    const bytes = document.buffer.byteLength;
    if (
      !Number.isFinite(this.maxBytes) ||
      this.maxBytes <= 0 ||
      bytes > this.maxBytes
    ) {
      return 'budget-exceeded';
    }
    const previous = this.entries.get(checksum);
    const previousBytes = previous?.document.buffer.byteLength ?? 0;
    let available = this.maxBytes - (this.bytes - previousBytes);
    for (const [key, entry] of this.entries) {
      if (key !== checksum && !pinned.has(key)) {
        available += entry.document.buffer.byteLength;
      }
    }
    // Never evict a prefetched hit: its source bytes were deliberately skipped.
    // Refuse admission before any mutation when protected entries leave no room.
    if (bytes > available) {
      return 'budget-exceeded';
    }
    for (const [key, entry] of this.entries) {
      if (this.bytes - previousBytes + bytes <= this.maxBytes) break;
      if (key === checksum || pinned.has(key)) continue;
      this.entries.delete(key);
      this.bytes -= entry.document.buffer.byteLength;
    }
    this.entries.set(checksum, {
      document,
      acceptedDeclaredIndices,
      diagnostics
    });
    this.bytes += bytes - previousBytes;
    return 'cached';
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
    this.meshes?.clear();
  }
}
