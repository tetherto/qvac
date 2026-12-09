import { HyperdriveDownloadFailedError } from '@/errors/index'

export async function downloadModelFromHyperdrive() {
  throw new HyperdriveDownloadFailedError('Hyperdrive downloads are unavailable in the browser')
}

export async function closeSeedingHyperdrives() {}
