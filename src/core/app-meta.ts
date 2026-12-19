import { build, name, productName, version } from '../../package.json'

export const APP_ID = build.appId
export const APP_NAME = productName
export const APP_VERSION = version
export const APP_DATA_DIRECTORY = name
