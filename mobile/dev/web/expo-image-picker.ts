/**
 * Web QA stand-in for expo-image-picker (see metro.config.js): what
 * `globalThis.__qaPick` holds (assets as the picker gives them) is "picked",
 * once; with nothing set the pick is cancelled. Lets qa:web reach the
 * composer's video states through + → Photo Library, the way a person does.
 */

type Asset = Record<string, unknown>;
const take = (): Asset[] | null => {
  const box = globalThis as unknown as { __qaPick?: Asset[] | null };
  const picked = box.__qaPick ?? null;
  box.__qaPick = null;
  return picked;
};
const result = () => {
  const assets = take();
  return assets?.length ? { canceled: false, assets } : { canceled: true, assets: null };
};

export const MediaTypeOptions = { Images: 'Images', Videos: 'Videos', All: 'All' };
export const VideoExportPreset = { Passthrough: 0 };
export const requestCameraPermissionsAsync = () => Promise.resolve({ granted: true });
export const requestMediaLibraryPermissionsAsync = () => Promise.resolve({ granted: true });
export const launchImageLibraryAsync = (_opts?: unknown) => Promise.resolve(result());
export const launchCameraAsync = (_opts?: unknown) => Promise.resolve(result());
export type ImagePickerAsset = {
  uri: string;
  type?: 'image' | 'video' | 'livePhoto' | 'pairedVideo';
  fileName?: string | null;
  mimeType?: string;
  fileSize?: number;
  width: number;
  height: number;
  duration?: number | null;
};
