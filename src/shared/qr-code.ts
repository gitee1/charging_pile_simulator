export const QR_CODE_LINK_MAX_LENGTH = 2048

export type PlatformQrCodeType = 0 | 1

export interface PlatformQrCodeReceipt {
  readonly qrType: PlatformQrCodeType
  readonly receivedAt: number
}

export interface PlatformGunQrCode extends PlatformQrCodeReceipt {
  readonly link: string
}

export function isHttpQrCodeLink(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
  } catch {
    return false
  }
}
