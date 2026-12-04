import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import {
  IMAGE_DIMENSIONS_TOO_LARGE_CODE,
  IMAGE_INVALID_CODE,
  MENU_IMAGE_MAX_DIMENSION,
  MENU_IMAGE_MAX_INPUT_PIXELS,
  processMenuImage,
} from './process-menu-image';

const rawGradient = (width: number, height: number, channels: 3 | 4 = 3) => {
  const raw = Buffer.alloc(width * height * channels);

  for (let index = 0; index < raw.length; index += 1) {
    raw[index] = (index * 7 + (index >> 6)) & 255;
  }

  return raw;
};

const gradient = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp(rawGradient(width, height, channels), {
    raw: { width, height, channels },
  });

const rejection = async (input: Buffer) => {
  const error: unknown = await processMenuImage(input).catch(
    (caught: unknown) => caught,
  );

  expect(error).toBeInstanceOf(BadRequestException);

  return (error as BadRequestException).getResponse();
};

describe('processMenuImage', () => {
  it('shrinks a large JPEG so the longest side is 1200 px and encodes WebP', async () => {
    const input = await gradient(3000, 2000).jpeg().toBuffer();

    const result = await processMenuImage(input);
    const meta = await sharp(result.buffer).metadata();

    expect(result.mimetype).toBe('image/webp');
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([
      MENU_IMAGE_MAX_DIMENSION,
      MENU_IMAGE_MAX_DIMENSION * (2 / 3),
    ]);
    expect(result.buffer.length).toBeLessThan(input.length);
  });

  it('shrinks portrait images by their height', async () => {
    const input = await gradient(1500, 3000).png().toBuffer();

    const meta = await sharp((await processMenuImage(input)).buffer).metadata();

    expect([meta.width, meta.height]).toEqual([600, 1200]);
  });

  it('never enlarges a small image', async () => {
    const input = await gradient(100, 80).png().toBuffer();

    const meta = await sharp((await processMenuImage(input)).buffer).metadata();

    expect([meta.width, meta.height]).toEqual([100, 80]);
  });

  it('keeps the transparency of a PNG', async () => {
    const input = await gradient(64, 64, 4).png().toBuffer();

    const meta = await sharp((await processMenuImage(input)).buffer).metadata();

    expect(meta.hasAlpha).toBe(true);
  });

  it('applies the EXIF orientation and strips all metadata', async () => {
    const input = await gradient(200, 100)
      .jpeg()
      .withMetadata({
        orientation: 6,
        exif: { IFD0: { Copyright: 'gps-and-author' } },
      })
      .toBuffer();
    const inputMeta = await sharp(input).metadata();

    const result = await processMenuImage(input);
    const meta = await sharp(result.buffer).metadata();

    expect(inputMeta.orientation).toBe(6);
    expect(inputMeta.exif).toBeDefined();
    expect([meta.width, meta.height]).toEqual([100, 200]);
    expect(meta.orientation).toBeUndefined();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(result.buffer.includes(Buffer.from('gps-and-author'))).toBe(false);
  });

  it('keeps only the first frame of an animated WebP', async () => {
    const frameHeight = 40;
    const input = await sharp(rawGradient(60, frameHeight * 3), {
      raw: {
        width: 60,
        height: frameHeight * 3,
        channels: 3,
        pageHeight: frameHeight,
      },
    })
      .webp()
      .toBuffer();
    const inputMeta = await sharp(input, { pages: -1 }).metadata();

    const meta = await sharp((await processMenuImage(input)).buffer, {
      pages: -1,
    }).metadata();

    expect(inputMeta.pages).toBe(3);
    expect(meta.pages ?? 1).toBe(1);
    expect(meta.height).toBe(frameHeight);
  });

  it('produces the same bytes for the same input so the content hash is stable', async () => {
    const input = await gradient(400, 300).jpeg().toBuffer();

    const first = await processMenuImage(input);
    const second = await processMenuImage(input);

    expect(first.buffer.equals(second.buffer)).toBe(true);
  });

  it('rejects a truncated image with a stable code', async () => {
    const jpeg = await gradient(800, 600).jpeg().toBuffer();

    expect(
      await rejection(jpeg.subarray(0, Math.floor(jpeg.length / 2))),
    ).toMatchObject({ code: IMAGE_INVALID_CODE });
  });

  it('rejects bytes with an image signature but no image inside', async () => {
    const forged = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(300, 7),
    ]);

    expect(await rejection(forged)).toMatchObject({ code: IMAGE_INVALID_CODE });
    expect(await rejection(Buffer.from('not an image at all'))).toMatchObject({
      code: IMAGE_INVALID_CODE,
    });
  });

  it('does not leak the decoder message in the error body', async () => {
    const body = await rejection(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));

    expect(JSON.stringify(body)).not.toMatch(/vips|jpeg datastream/i);
  });

  it('rejects an image over the pixel limit with its own code', async () => {
    const side = Math.ceil(Math.sqrt(MENU_IMAGE_MAX_INPUT_PIXELS)) + 50;
    const bomb = await sharp({
      create: {
        width: side,
        height: side,
        channels: 3,
        background: '#ffffff',
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);
    expect(await rejection(bomb)).toMatchObject({
      code: IMAGE_DIMENSIONS_TOO_LARGE_CODE,
    });
  });
});
