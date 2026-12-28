/** Finds the walls in the picture of a floor plan, once for each picture. */
import { findWalls, type Wall } from "./logic";

/** The picture is made this small to look for its walls: enough for them, and quick on a phone. */
const LOOK_PX = 1600;

/** The walls of the pictures of this visit, by address. The page draws the plan anew with every tab. */
const known = new Map<string, Promise<Wall[]>>();

/** The walls of a picture, in its pixels. Without any, nothing snaps to them. */
export function wallsFor(image: string): Promise<Wall[]> {
  if (!known.has(image)) {
    if (known.size >= 30) known.clear();
    known.set(image, wallsOf(image).catch(() => []));
  }
  return known.get(image)!;
}

async function wallsOf(image: string): Promise<Wall[]> {
  const picture = new Image();
  picture.src = image;
  await picture.decode();
  const { naturalWidth: w, naturalHeight: h } = picture;
  const scale = Math.min(1, LOOK_PX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ink = canvas.getContext("2d", { willReadFrequently: true });
  if (!ink) return [];
  ink.fillStyle = "#fff";
  ink.fillRect(0, 0, canvas.width, canvas.height);
  ink.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const { data } = ink.getImageData(0, 0, canvas.width, canvas.height);
  const grey = new Uint8Array(data.length / 4);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[4 * i] + 0.59 * data[4 * i + 1] + 0.11 * data[4 * i + 2];
  const real = (n: number): number => n / scale;
  return findWalls(grey, canvas.width, canvas.height).map((wall) => ({
    way: wall.way, at: real(wall.at), from: real(wall.from), to: real(wall.to), half: real(wall.half),
  }));
}
