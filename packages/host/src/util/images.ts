export interface ParsedImageDataUrl {
  mime: string;
  base64: string;
}
const DATA_URL_IMAGE_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;
export function parseImageDataUrl(url: string): ParsedImageDataUrl | undefined {
  const match = url.match(DATA_URL_IMAGE_RE);
  if (!match) return;
  return { mime: match[1], base64: match[2].replace(/\s+/g, "") };
}
export function stripImageDataUrl(url: string): string {
  return parseImageDataUrl(url)?.base64 ?? url;
}
export type DescribeImage = (dataUrl: string) => Promise<string | undefined>;
export async function describeAndDrop(
  dataUrl: string,
  describe: DescribeImage | undefined,
  fallbackLabel: string,
): Promise<{ description: string; keepDataUrl: boolean; dataUrl?: string }> {
  if (describe) {
    try {
      const description = await describe(dataUrl);
      if (description) return { description, keepDataUrl: false };
    } catch { }
  }
  return { description: fallbackLabel, keepDataUrl: true, dataUrl };
}