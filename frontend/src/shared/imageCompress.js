/**
 * Compress an uploaded image to roughly maxWidth px (default 1280px) before upload
 * so mobile 4G uploads remain fast without failing on non-image or test environments.
 */
export async function compressImageToWidth(file, maxWidth = 1280, quality = 0.84) {
  if (!file || typeof document === "undefined" || typeof createImageBitmap === "undefined") {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!width || !height || width <= maxWidth) {
      bitmap.close();
      return file;
    }

    const scale = maxWidth / width;
    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }
    const baseName = (file.name || "photo.jpg").replace(/\.[^.]+$/, "");
    return new File([blob], `${baseName}.jpg`, {
      type: "image/jpeg",
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  }
}
