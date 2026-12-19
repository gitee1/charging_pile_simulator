import type { PreloadApi } from '../../preload/api'

import type { DesktopUpdateApi } from '../../shared/desktop-update'

declare global { interface Window { ykc: PreloadApi; desktopUpdates?: DesktopUpdateApi } }
export {}
