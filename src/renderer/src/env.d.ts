import type { PreloadApi } from '../../preload/api'

declare global { interface Window { ykc: PreloadApi } }
export {}
