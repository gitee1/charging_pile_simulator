declare module 'qrcode' {
  interface QrCodeOptions {
    readonly errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'
    readonly margin?: number
    readonly width?: number
  }

  const QRCode: {
    toDataURL(text: string, options?: QrCodeOptions): Promise<string>
  }

  export default QRCode
}
