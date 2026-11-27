/** Web QA stand-in for expo-image-manipulator (see metro.config.js): the picture as it was. */

export enum SaveFormat {
  JPEG = 'jpeg',
  PNG = 'png',
  WEBP = 'webp',
}

export function manipulateAsync(uri: string) {
  return Promise.resolve({ uri, width: 640, height: 400 });
}
