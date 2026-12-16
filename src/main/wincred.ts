import { spawnSync } from 'node:child_process'
import type { SecretLocation, SecretStore } from './secrets'

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class AsfCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public long LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredWrite(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr cred);
}
"@
$action = $env:ASF_CRED_ACTION
$target = $env:ASF_CRED_TARGET
if ($target -notmatch '^[A-Za-z0-9./_-]+$') { exit 2 }
function Read-Secret([IntPtr]$pointer) {
  $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($pointer, [type][AsfCred+CREDENTIAL])
  $blob = New-Object byte[] ([int]$cred.CredentialBlobSize)
  if ($blob.Length -gt 0) {
    [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $blob, 0, $blob.Length)
  }
  [AsfCred]::CredFree($pointer)
  return [Text.Encoding]::UTF8.GetString($blob)
}
if ($action -eq 'has') {
  $outPtr = [IntPtr]::Zero
  $ok = [AsfCred]::CredRead($target, 1, 0, [ref]$outPtr)
  if ($ok) { [AsfCred]::CredFree($outPtr); exit 0 }
  exit 3
}
if ($action -eq 'delete') {
  [void][AsfCred]::CredDelete($target, 1, 0)
  exit 0
}
if ($action -eq 'get') {
  $outPtr = [IntPtr]::Zero
  $ok = [AsfCred]::CredRead($target, 1, 0, [ref]$outPtr)
  if (-not $ok) { exit 3 }
  $text = Read-Secret $outPtr
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))
  exit 0
}
if ($action -eq 'set') {
  $b64 = [Console]::In.ReadToEnd().Trim()
  $raw = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
  $bytes = [Text.Encoding]::UTF8.GetBytes($raw)
  $ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
  [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
  $cred = New-Object AsfCred+CREDENTIAL
  $cred.Type = 1
  $cred.TargetName = $target
  $cred.UserName = 'openai'
  $cred.CredentialBlobSize = [uint32]$bytes.Length
  $cred.CredentialBlob = $ptr
  $cred.Persist = 2
  $ok = [AsfCred]::CredWrite([ref]$cred, 0)
  $code = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
  [Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
  if (-not $ok) { [Console]::Error.Write("win32:$code"); exit 1 }
  exit 0
}
exit 2
`

function assertTarget(target: string): void {
  if (!/^[A-Za-z0-9./_-]+$/.test(target)) throw new Error('Tên credential không hợp lệ.')
}

function runCred(
  action: 'set' | 'get' | 'has' | 'delete',
  target: string,
  secret?: string,
): { status: number; stdout: string } {
  assertTarget(target)
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64')
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      input: secret === undefined ? '' : Buffer.from(secret, 'utf8').toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      env: { ...process.env, ASF_CRED_ACTION: action, ASF_CRED_TARGET: target },
    },
  )
  return { status: result.status ?? 1, stdout: result.stdout ?? '' }
}

export function createWindowsCredentialStore(
  legacy: SecretStore,
  target = 'AnimeSlideshowFactory/openai-api-key',
): SecretStore {
  const readCredential = (): string | null => {
    const result = runCred('get', target)
    if (result.status !== 0 || result.stdout.trim().length === 0) return null
    return Buffer.from(result.stdout.trim(), 'base64').toString('utf8')
  }

  return {
    set(name, value) {
      if (name !== 'openai') {
        legacy.set(name, value)
        return
      }
      const result = runCred('set', target, value)
      if (result.status !== 0) {
        legacy.set(name, value)
        return
      }
      legacy.clear(name)
    },
    has(name) {
      if (name !== 'openai') return legacy.has(name)
      return runCred('has', target).status === 0 || legacy.has(name)
    },
    clear(name) {
      if (name !== 'openai') {
        legacy.clear(name)
        return
      }
      runCred('delete', target)
      legacy.clear(name)
    },
    read(name) {
      if (name !== 'openai') return legacy.read(name)
      const current = readCredential()
      if (current) return current
      const old = legacy.read(name)
      if (!old) return null
      const moved = runCred('set', target, old)
      if (moved.status === 0) legacy.clear(name)
      return old
    },
    location(): SecretLocation {
      if (runCred('has', target).status === 0) return 'credential-manager'
      if (legacy.has('openai')) return legacy.location()
      return 'credential-manager'
    },
  }
}
