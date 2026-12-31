/**
 * The Model library photos the first-run page shows. Named here rather than
 * read from `publicModels`, whose dimension fields the start screen would
 * otherwise load with the app; startModelPhotos.test.ts keeps the two in step.
 */
export const startModelPhotos = [
  { slug: 'hammer-holder-wall-mount', name: 'Hammer Holder Wall Mount' },
  { slug: 'apple-tv-4k-wall-mount', name: 'Apple TV 4K Wall Mount' },
  { slug: 'walking-stick-foot', name: 'Walking Stick Foot' },
  { slug: 'easy-classic-clothes-pin', name: 'Easy Classic Clothes Pin' },
  {
    slug: 'security-camera-weather-shield',
    name: 'Security Camera Weather Shield'
  }
] as const;

/** Every photo's own size, so its space is known before it loads. */
export const startModelPhotoSize = { width: 1248, height: 832 } as const;
