import * as ImagePicker from 'expo-image-picker';
import { admit, pickPhotos } from '../src/lib/files';

jest.mock('expo-image-picker', () => ({
  VideoExportPreset: { H264_1280x720: 6 },
  launchImageLibraryAsync: jest.fn(),
}));

const launch = ImagePicker.launchImageLibraryAsync as jest.Mock;

describe('picking from the photo library (#101)', () => {
  it('offers videos beside photos, sized to send', async () => {
    launch.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///tmp/a/IMG_1.mov', type: 'video', fileSize: 9_000_000, width: 1, height: 1 },
        { uri: 'file:///tmp/a/IMG_2.jpg', type: 'image', fileSize: 1_000, width: 1, height: 1 },
      ],
    });
    const files = await pickPhotos(3);
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaTypes: ['images', 'videos'],
        videoExportPreset: 6,
        selectionLimit: 3,
      })
    );
    expect(files.map((f) => [f.name, f.mime])).toEqual([
      ['IMG_1.mov', 'video/quicktime'],
      ['IMG_2.jpg', 'image/jpeg'],
    ]);
  });

  it('says so when a video is too big, and keeps the rest', () => {
    const file = (name: string, size: number) => ({ uri: name, name, mime: 'video/mp4', size });
    const { kept, refused } = admit([file('long.mov', 60 * 1024 * 1024), file('short.mov', 5)], 5);
    expect(kept.map((f) => f.name)).toEqual(['short.mov']);
    expect(refused).toContain('long.mov is 60 MB');
  });
});
