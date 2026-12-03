import { detectImageType } from './image-signature';

function webp(tag = 'WEBP') {
  return Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x24, 0, 0, 0]),
    Buffer.from(tag),
    Buffer.from('VP8 '),
  ]);
}

describe('detectImageType', () => {
  it('detects jpeg, png and webp by their signature', () => {
    expect(
      detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])),
    ).toBe('image/jpeg');
    expect(
      detectImageType(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
      ),
    ).toBe('image/png');
    expect(detectImageType(webp())).toBe('image/webp');
  });

  it('rejects text declared as an image, empty and truncated buffers', () => {
    expect(detectImageType(Buffer.from('BBBBBBBBBBBBBBBB'))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
    expect(detectImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(
      detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])),
    ).toBeNull();
  });

  it('rejects gif, svg and riff containers that are not webp', () => {
    expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(
      detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeNull();
    expect(detectImageType(webp('WAVE'))).toBeNull();
    expect(detectImageType(Buffer.from('RIFF'))).toBeNull();
  });
});
