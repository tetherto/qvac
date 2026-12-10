import { HyperdriveDownloadFailedError } from '@/errors/index'

export async function downloadModelFromHyperdrive() {
  throw new HyperdriveDownloadFailedError(
    'Hyperdrive downloads are not available in the browser yet'
  )
}

export async function closeSeedingHyperdrives() {}
