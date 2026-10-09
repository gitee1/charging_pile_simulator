export const QR_CODE_LINK_MAX_LENGTH = 2048

export function isHttpQrCodeLink(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}
