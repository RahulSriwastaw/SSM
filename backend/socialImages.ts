import { randomUUID } from 'node:crypto';
import { LocalSocialStore } from './socialLocalStore.js';
import { getObjectR2, loadR2Settings, presignR2, putObjectR2, r2Key, r2SettingsFor } from './socialR2.js';
import { THUMBNAIL_MAX_BYTES, THUMBNAIL_SMALL_MAX_BYTES } from '../services/socialMedia.js';

/** Detects JPEG / PNG from the file's first bytes (the declared type is not trusted). */
export function imageType(bytes: Buffer): 'image/jpeg' | 'image/png' | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}
const decode = (value: unknown, max: number, label: string) => {
  if (typeof value !== 'string' || !value) throw new Error(`${label} is missing.`);
  const bytes = Buffer.from(value.replace(/^data:image\/[a-z]+;base64,/, ''), 'base64');
  if (!bytes.length || bytes.length > max) throw new Error(`${label} must be up to ${Math.round(max / 1024)} KB.`);
  if (!imageType(bytes)) throw new Error(`${label} must be a JPG or PNG image.`);
  return bytes;
};

/**
 * Saves a custom thumbnail: the full image (≤ 2 MB, used by YouTube, Facebook, Instagram, LinkedIn)
 * and a small copy (≤ 200 KB, ≤ 320 px, JPEG — Telegram's limit). The browser makes both copies.
 */
export async function saveThumbnail(db: any, uid: string, input: any) {
  const image = decode(input?.image, THUMBNAIL_MAX_BYTES, 'Thumbnail');
  const small = input?.small ? decode(input.small, THUMBNAIL_SMALL_MAX_BYTES, 'Small thumbnail') : null;
  if (small && imageType(small) !== 'image/jpeg') throw new Error('Small thumbnail must be JPEG.');
  const type = imageType(image)!, ext = type === 'image/png' ? 'png' : 'jpg';
  const id = randomUUID(), storagePath = `${uid}/thumbs/${id}.${ext}`, smallPath = small ? `${uid}/thumbs/${id}-small.jpg` : null;
  const width = Number.isInteger(input?.width) ? input.width : null, height = Number.isInteger(input?.height) ? input.height : null;
  const name = typeof input?.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 200) : `thumbnail.${ext}`;
  const r2 = await loadR2Settings(db, uid).catch(() => undefined);
  let backend: Record<string, string> = {};
  if (r2?.verifiedAt) {
    await putObjectR2(r2, r2Key(storagePath), image, type);
    if (small && smallPath) await putObjectR2(r2, r2Key(smallPath), small, 'image/jpeg');
    backend = { storage_backend: 'r2', storage_bucket: r2.bucket };
  } else if (db instanceof LocalSocialStore) {
    db.writeImage(storagePath, image);
    if (small && smallPath) db.writeImage(smallPath, small);
  } else throw new Error('Connect video storage (Accounts → Video storage) to save thumbnails.');
  const row = await db.from('social_images').insert({ id, owner_uid: uid, name, size: image.length, content_type: type, width, height, storage_path: storagePath, small_path: smallPath, ...backend }).select('id,name,size,width,height').single();
  if (row.error) throw new Error('Could not save the thumbnail. Try again.');
  return row.data;
}

async function imageRow(db: any, uid: string, id: string) {
  const row = await db.from('social_images').select('*').eq('id', id).eq('owner_uid', uid).single();
  if (row.error) throw new Error('Thumbnail not found. Choose it again.');
  return row.data;
}
/** Bytes of a thumbnail; `small` gives the Telegram copy (falls back to none). */
export async function loadThumbnail(db: any, uid: string, id: string, small = false): Promise<{ bytes: Buffer; type: string } | null> {
  const row = await imageRow(db, uid, id);
  const p = small ? row.small_path : row.storage_path;
  if (!p) return null;
  const bytes = row.storage_backend === 'r2'
    ? await getObjectR2(await r2SettingsFor(db, uid, row.storage_bucket), r2Key(p))
    : db instanceof LocalSocialStore ? db.readImage(p) : null;
  return bytes ? { bytes, type: small ? 'image/jpeg' : row.content_type } : null;
}
/** A temporary public link (cloud storage only) — Instagram fetches its cover image from a URL. */
export async function thumbnailLink(db: any, uid: string, id: string, seconds = 3600): Promise<string | null> {
  const row = await imageRow(db, uid, id);
  return row.storage_backend === 'r2' ? presignR2(await r2SettingsFor(db, uid, row.storage_bucket), 'GET', r2Key(row.storage_path), seconds) : null;
}
/** Preview link for the browser. */
export async function thumbnailPreview(db: any, uid: string, id: string) {
  const row = await imageRow(db, uid, id);
  if (row.storage_backend === 'r2') return presignR2(await r2SettingsFor(db, uid, row.storage_bucket), 'GET', r2Key(row.storage_path), 600);
  if (db instanceof LocalSocialStore) return `/api/social/local-media?token=${db.signMedia(row.storage_path, 'read', 600)}`;
  throw new Error('Thumbnail preview is unavailable.');
}
