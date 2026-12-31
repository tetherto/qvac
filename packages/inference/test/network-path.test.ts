import test from 'brittle'
import { isNetworkPath } from '@/utils/network-path'

const NETWORK = [
  '\\\\host\\share\\voice.wav',
  '//host/share/voice.wav',
  '/\\host/share/voice.wav',
  '\\/host\\share\\voice.wav',
  '\\\\host@SSL\\DavWWWRoot\\voice.wav',
  '\\\\127.0.0.1\\share\\voice.wav',
  '\\\\?\\UNC\\host\\share\\voice.wav',
  '//?/unc/host/share/voice.wav',
  '\\\\.\\UNC\\host\\share\\voice.wav',
  '\\??\\UNC\\host\\share\\voice.wav',
  '\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share\\voice.wav',
  '\\\\.\\C:\\..\\UNC\\host\\share\\voice.wav'
]

const LOCAL = [
  'C:\\voices\\voice.wav',
  'C:/voices/voice.wav',
  '\\voices\\voice.wav',
  '/voices/voice.wav',
  'voices\\voice.wav',
  '..\\voices\\voice.wav',
  'voice.wav',
  '',
  '\\\\?\\C:\\voices\\voice.wav',
  '\\\\.\\C:\\voices\\voice.wav',
  '\\??\\C:\\voices\\voice.wav'
]

test('a path that names a host is a network path on Windows', function (t) {
  for (const filePath of NETWORK) t.ok(isNetworkPath(filePath, 'win32'), filePath)
})

test('a path on a local drive is not a network path', function (t) {
  for (const filePath of LOCAL) t.absent(isNetworkPath(filePath, 'win32'), filePath || '(empty)')
})

test('no path names a host outside Windows', function (t) {
  for (const platform of ['darwin', 'linux', 'ios', 'android']) {
    for (const filePath of NETWORK) t.absent(isNetworkPath(filePath, platform))
  }
})
