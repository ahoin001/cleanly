// The only things Cleanly ever does with administrator rights, and the rules each must pass first.
// Pure: main builds these operations from its own scan results, validates them here, and only then
// turns them into a script. Nothing the interface sends reaches this file.

export type ElevatedOp =
  | { op: 'rmdir'; path: string }
  | { op: 'rmfile'; path: string }
  | { op: 'regdel'; key: string; backup: string }
  | { op: 'regdelval'; key: string; value: string }
  | { op: 'regimport'; file: string }
  | { op: 'svcdel'; name: string }
  | { op: 'taskdel'; path: string; name: string }
  | { op: 'clearUpdateDownloads' }
  | { op: 'deliveryCache' }
  | { op: 'componentCleanup' };

export interface WinEnv {
  systemRoot: string;      // C:\Windows
  programFiles: string[];  // C:\Program Files, C:\Program Files (x86)
  programData: string;     // C:\ProgramData
  publicDir: string;       // C:\Users\Public
  /** where registry backups live; regimport only reads from here */
  backupDir: string;
}

const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const inside = (dir: string, p: string) => norm(p).startsWith(`${norm(dir)}\\`);

/** Characters that would mean something to cmd.exe or PowerShell, plus wildcards. Real install paths never need them. */
const UNSAFE = /["%^&|<>*?`$;\r\n\0]/;
const BAD_SEGMENT = /(^|\\)\.\.?(\\|$)|[. ](\\|$)/;

const PROGRAM_PROTECTED = new Set([
  'common files', 'windowsapps', 'modifiablewindowsapps', 'windows nt', 'windows defender', 'windows defender advanced threat protection',
  'windows mail', 'windows media player', 'windows photo viewer', 'windows portable devices', 'windows security', 'windows sidebar',
  'windowspowershell', 'internet explorer', 'microsoft', 'microsoft update health tools', 'reference assemblies', 'msbuild', 'dotnet',
  'uninstall information', 'installshield installation information', 'package cache', 'packages', 'usoprivate', 'usoshared', 'ssh',
  'desktop', 'documents', 'start menu', 'templates', 'application data', 'microsoft onedrive', 'windows kits', 'regid.1991-06.com.microsoft',
]);

const REG_PROTECTED = new Set([
  'microsoft', 'classes', 'policies', 'wow6432node', 'clients', 'registeredapplications', 'odbc', 'windows', 'intel', 'khronos',
  'openssh', 'partner', 'defaultuserenvironment', 'dotnet', 'setup',
]);

const UNINSTALL_KEY = /^hklm\\software\\(wow6432node\\)?microsoft\\windows\\currentversion\\uninstall\\[^\\]+$/;
const RUN_KEY = /^hklm\\software\\(wow6432node\\)?microsoft\\windows\\currentversion\\run$/;

function okPath(p: string): boolean {
  return /^[a-zA-Z]:\\/.test(p) && p.length <= 1024 && !UNSAFE.test(p) && !BAD_SEGMENT.test(p);
}

/** HKEY_LOCAL_MACHINE\... and HKLM\... are the same key. */
export function shortHive(key: string): string {
  return key.replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU');
}

/** Returns why the operation is refused, or null when it may run. */
export function refuseOp(o: ElevatedOp, env: WinEnv): string | null {
  switch (o.op) {
    case 'rmdir': {
      if (!okPath(o.path)) return 'not a plain local path';
      for (const base of [...env.programFiles, env.programData]) {
        if (!inside(base, o.path)) continue;
        const first = norm(o.path).slice(norm(base).length + 1).split('\\')[0];
        if (PROGRAM_PROTECTED.has(first) || first.startsWith('windows') || first.startsWith('microsoft')) return 'a shared system folder';
        return null;
      }
      return 'outside Program Files and ProgramData';
    }
    case 'rmfile': {
      if (!okPath(o.path) || !/\.lnk$/i.test(o.path)) return 'only shortcuts can be removed as single files';
      const startMenu = `${env.programData}\\Microsoft\\Windows\\Start Menu\\Programs`;
      const desktop = `${env.publicDir}\\Desktop`;
      return inside(startMenu, o.path) || inside(desktop, o.path) ? null : 'outside the shared Start menu and desktop';
    }
    case 'regdel': {
      const key = shortHive(o.key);
      const k = key.toLowerCase();
      if (UNSAFE.test(key) || key.length > 512) return 'not a plain key';
      if (!okPath(o.backup) || !inside(env.backupDir, o.backup) || !/\.reg$/i.test(o.backup)) return 'no safe backup location';
      if (UNINSTALL_KEY.test(k)) return null;
      const m = /^hklm\\software\\(wow6432node\\)?([^\\]+)(\\[^\\]+)*$/.exec(k);
      if (!m) return 'outside HKLM\\SOFTWARE';
      return REG_PROTECTED.has(m[2]) ? 'a shared system key' : null;
    }
    case 'regdelval': {
      const key = shortHive(o.key);
      if (!RUN_KEY.test(key.toLowerCase())) return 'only startup entries can be removed as single values';
      return UNSAFE.test(o.value) || o.value.length === 0 || o.value.length > 260 ? 'not a plain value name' : null;
    }
    case 'regimport':
      return okPath(o.file) && inside(env.backupDir, o.file) && /\.reg$/i.test(o.file) ? null : 'not one of our own backups';
    case 'svcdel':
      return /^[A-Za-z0-9_.\- ]{1,128}$/.test(o.name) ? null : 'not a plain service name';
    case 'taskdel': {
      if (UNSAFE.test(o.path) || UNSAFE.test(o.name) || !o.name || !/^\\([^\\]+\\)*$/.test(o.path)) return 'not a plain task name';
      return /^\\microsoft\\/i.test(o.path) ? 'a Windows task' : null;
    }
    case 'clearUpdateDownloads':
    case 'deliveryCache':
    case 'componentCleanup':
      return null;
  }
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** One PowerShell statement block per operation. Each sets $bytes when it knows how much it removed. */
function body(o: ElevatedOp, env: WinEnv): string {
  switch (o.op) {
    case 'rmdir':
      // rd removes a junction itself instead of following it, which Remove-Item -Recurse has not always done
      return `$p=${lit(o.path)}; NoLink $p; $bytes=Size $p; & cmd.exe /d /c rd /s /q "$p" | Out-Null; if(Test-Path -LiteralPath $p){ throw 'still there' }`;
    case 'rmfile':
      return `$p=${lit(o.path)}; NoLink $p; $bytes=(Get-Item -LiteralPath $p -Force).Length; Remove-Item -LiteralPath $p -Force`;
    case 'regdel':
      return `$k=${lit(shortHive(o.key))}; & reg.exe export $k ${lit(o.backup)} /y | Out-Null; if($LASTEXITCODE -ne 0){ throw 'backup failed' }; & reg.exe delete $k /f | Out-Null; if($LASTEXITCODE -ne 0){ throw 'delete failed' }`;
    case 'regdelval':
      return `& reg.exe delete ${lit(shortHive(o.key))} /v ${lit(o.value)} /f | Out-Null; if($LASTEXITCODE -ne 0){ throw 'delete failed' }`;
    case 'regimport':
      return `& reg.exe import ${lit(o.file)} 2>&1 | Out-Null; if($LASTEXITCODE -ne 0){ throw 'import failed' }`;
    case 'svcdel':
      return `$n=${lit(o.name)}; & sc.exe stop $n | Out-Null; & sc.exe delete $n | Out-Null; if($LASTEXITCODE -ne 0){ throw 'delete failed' }`;
    case 'taskdel':
      return `Unregister-ScheduledTask -TaskPath ${lit(o.path)} -TaskName ${lit(o.name)} -Confirm:$false`;
    case 'clearUpdateDownloads': {
      const dir = `${env.systemRoot}\\SoftwareDistribution\\Download`;
      return [
        `$p=${lit(dir)}; NoLink $p`,
        `$was=(Get-Service wuauserv -ErrorAction SilentlyContinue).Status`,
        `Stop-Service wuauserv -Force -ErrorAction SilentlyContinue`,
        `$before=Size $p`,
        `Get-ChildItem -LiteralPath $p -Force | ForEach-Object { if($_.PSIsContainer){ & cmd.exe /d /c rd /s /q "$($_.FullName)" | Out-Null } else { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue } }`,
        `$bytes=$before-(Size $p)`,
        `if($was -eq 'Running'){ Start-Service wuauserv -ErrorAction SilentlyContinue }`,
      ].join('; ');
    }
    case 'deliveryCache':
      return `Delete-DeliveryOptimizationCache -Force`;
    case 'componentCleanup':
      return `& dism.exe /online /Cleanup-Image /StartComponentCleanup | Out-Null; if($LASTEXITCODE -ne 0){ throw "DISM exit $LASTEXITCODE" }`;
  }
}

/** The whole elevated script. Results go to `resultFile` as JSON: [{ i, ok, bytes, err }]. */
export function buildScript(ops: readonly ElevatedOp[], env: WinEnv, resultFile: string): string {
  const head = [
    `$ErrorActionPreference='Stop'`,
    `$r=@()`,
    `function Size($p){ try { [double]((Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum) } catch { 0 } }`,
    `function NoLink($p){ $i=Get-Item -LiteralPath $p -Force; if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){ throw 'is a link' } }`,
  ];
  const steps = ops.map(
    (o, i) => `$bytes=0; try { ${body(o, env)}; $r+=@{i=${i};ok=$true;bytes=[double]$bytes;err=''} } catch { $r+=@{i=${i};ok=$false;bytes=0;err="$($_.Exception.Message)"} }`,
  );
  const tail = [`ConvertTo-Json -InputObject @($r) -Compress | Set-Content -LiteralPath ${lit(resultFile)} -Encoding UTF8`];
  return [...head, ...steps, ...tail].join('\n');
}
