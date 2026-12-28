import type { PublicModel } from './publicModels';
import type { LIBRARY_MODELS } from './glimpseContract';

const groups: Partial<
  Record<PublicModel['slug'], (typeof LIBRARY_MODELS)[number]>
> = {
  'hammer-holder': 'rack',
  'gridfinity-bin': 'bin',
  'hammer-holder-wall-mount': 'holder',
  'walking-stick-foot': 'foot',
  'apple-tv-4k-wall-mount': 'tv_mount',
  'diy-core-one-filter': 'filter',
  'easy-classic-clothes-pin': 'clothespin',
  'security-camera-weather-shield': 'shield'
};
export function libraryGroup(model?: PublicModel) {
  return model ? (groups[model.slug] ?? 'other') : 'catalog';
}
