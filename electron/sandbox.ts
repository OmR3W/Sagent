// Windows komut kum havuzu: ajanın komutları kısıtlı token (WRITE_RESTRICTED) ile çalışır; her yer okunur,
// yalnız çalışma alanı klasörlerine ve kum havuzu TEMP'ine yazılır. Yönetici ya da sistem ayarı gerekmez.
// Yardımcı .NET Framework'ün (Windows'ta hazır) csc'siyle bir kez derlenir. Sınırlar: ağ kapatılmaz;
// schannel HTTPS (curl.exe, Invoke-WebRequest) çalışmaz; Git Bash çalışmaz (msys sinyal borusu), kabuk PowerShell olur.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n.ts';

const SOURCE = String.raw`// sandbox.exe -- <komut satırı>: komutu kısıtlı token ile çalıştırır; SAGENT_SB_RW (satır satır) klasörlerine yazabilir.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

static class Sandbox {
  // Kısıtlı tokenın yazma SID'i: S-1-15 SID'leri kısıt listesine girmiyor; sabit, hesaba ait olmayan bir yerel SID.
  const string WRITE_SID = "S-1-5-21-3478129623-1189271330-2847503617-4242";

  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr proc, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr existing, uint flags, uint disableCount, IntPtr disable, uint deleteCount, IntPtr delete, uint restrictCount, SID_AND_ATTRIBUTES[] restrict, out IntPtr newToken);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int len, out int retLen);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, ref TOKEN_DEFAULT_DACL info, int len);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool InitializeAcl(IntPtr acl, int len, int rev);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AddAccessAllowedAce(IntPtr acl, int rev, uint mask, IntPtr sid);
  [DllImport("advapi32.dll")] static extern int GetLengthSid(IntPtr sid);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string s, out IntPtr sid);

  [StructLayout(LayoutKind.Sequential)] struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] struct TOKEN_DEFAULT_DACL { public IntPtr Dacl; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long a, b; public uint LimitFlags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION Basic; public IO_COUNTERS Io; public UIntPtr a, b, c, d; }

  static void Check(bool ok, string what) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), what); }
  static IntPtr Sid(string s) { IntPtr p; Check(ConvertStringSidToSid(s, out p), "sid"); return p; }

  // Ham komut satırında "--" sonrası: Node'un tırnakladığı biçim olduğu gibi kalır.
  static string Rest() {
    string s = Environment.CommandLine; int i = 0;
    if (s.Length > 0 && s[0] == '"') i = s.IndexOf('"', 1) + 1; else while (i < s.Length && s[i] != ' ') i++;
    while (i < s.Length && s[i] == ' ') i++;
    if (!s.Substring(i).StartsWith("-- ")) throw new ArgumentException("kullanım: sandbox.exe -- komut");
    return s.Substring(i + 3);
  }

  // Klasöre bu SID için değiştirme izni (alt öğelere miras); zaten varsa dokunmaz.
  static void Grant(string dir, SecurityIdentifier sid) {
    var sec = Directory.GetAccessControl(dir);
    foreach (FileSystemAccessRule r in sec.GetAccessRules(true, true, typeof(SecurityIdentifier)))
      if (r.IdentityReference.Equals(sid) && r.AccessControlType == AccessControlType.Allow && (r.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify
        && (r.InheritanceFlags & (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)) == (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)) return;
    sec.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
    Directory.SetAccessControl(dir, sec);
  }

  static int Main() {
    try {
      string cmd = Rest();
      IntPtr wSid = Sid(WRITE_SID);
      var sid = new SecurityIdentifier(wSid);
      foreach (string d in (Environment.GetEnvironmentVariable("SAGENT_SB_RW") ?? "").Split('\n'))
        if (d.Trim().Length > 0 && Directory.Exists(d.Trim())) Grant(d.Trim(), sid);
      Environment.SetEnvironmentVariable("SAGENT_SB_RW", null);

      IntPtr tok;
      Check(OpenProcessToken(GetCurrentProcess(), 0x0002 | 0x0008 | 0x0001 | 0x0080 /* DUPLICATE|QUERY|ASSIGN_PRIMARY|ADJUST_DEFAULT */, out tok), "OpenProcessToken");
      // Oturum (logon) SID'i: konsol/masaüstü nesnelerine yazabilsin
      int len; GetTokenInformation(tok, 2 /* TokenGroups */, IntPtr.Zero, 0, out len);
      IntPtr groups = Marshal.AllocHGlobal(len);
      Check(GetTokenInformation(tok, 2, groups, len, out len), "TokenGroups");
      int count = Marshal.ReadInt32(groups); IntPtr logon = IntPtr.Zero;
      int sz = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)), off = IntPtr.Size; // GroupCount + hizalama
      for (int i = 0; i < count; i++) {
        var g = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(groups + off + i * sz, typeof(SID_AND_ATTRIBUTES));
        if ((g.Attributes & 0xC0000000) == 0xC0000000) logon = g.Sid; // SE_GROUP_LOGON_ID
      }
      var restrict = new List<SID_AND_ATTRIBUTES> { new SID_AND_ATTRIBUTES { Sid = wSid } };
      if (logon != IntPtr.Zero) restrict.Add(new SID_AND_ATTRIBUTES { Sid = logon });
      // Everyone: NUL/CON aygıtları; RESTRICTED: Windows'un kısıtlı süreçlere açtığı nesneler (BaseNamedObjects, kayıt defteri)
      foreach (string w in new[] { "S-1-1-0", "S-1-5-12" }) restrict.Add(new SID_AND_ATTRIBUTES { Sid = Sid(w) });
      IntPtr rtok;
      Check(CreateRestrictedToken(tok, 0x8 /* WRITE_RESTRICTED */ | 0x1 /* DISABLE_MAX_PRIVILEGE */, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)restrict.Count, restrict.ToArray(), out rtok), "CreateRestrictedToken");
      // Çocuğun oluşturduğu nesneler (boru, olay) kendisine yazılabilir olsun: varsayılan DACL'a kullanıcı + SYSTEM + kısıt SID'leri
      IntPtr user = Sid(WindowsIdentity.GetCurrent().User.Value), system = Sid("S-1-5-18");
      var sids = new List<IntPtr> { user, system, wSid }; if (logon != IntPtr.Zero) sids.Add(logon);
      int aclLen = 8; foreach (var s in sids) aclLen += 8 + GetLengthSid(s);
      IntPtr acl = Marshal.AllocHGlobal(aclLen);
      Check(InitializeAcl(acl, aclLen, 2), "InitializeAcl");
      foreach (var s in sids) Check(AddAccessAllowedAce(acl, 2, 0x10000000 /* GENERIC_ALL */, s), "AddAccessAllowedAce");
      var dd = new TOKEN_DEFAULT_DACL { Dacl = acl };
      Check(SetTokenInformation(rtok, 6 /* TokenDefaultDacl */, ref dd, Marshal.SizeOf(dd)), "TokenDefaultDacl");

      var si = new STARTUPINFO();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
      si.dwFlags = 0x100; // STARTF_USESTDHANDLES
      si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
      PROCESS_INFORMATION pi;
      Check(CreateProcessAsUser(rtok, null, cmd, IntPtr.Zero, IntPtr.Zero, true, 0x4 /* SUSPENDED */ | 0x400 /* UNICODE_ENV */, IntPtr.Zero, Environment.CurrentDirectory, ref si, out pi), "CreateProcessAsUser");

      // sandbox.exe öldürülünce (taskkill /T ya da kapanış) iş nesnesi kapanır, komut ve alt süreçleri de ölür
      IntPtr job = CreateJobObject(IntPtr.Zero, null);
      var jl = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION(); jl.Basic.LimitFlags = 0x2000; // KILL_ON_JOB_CLOSE
      Check(SetInformationJobObject(job, 9, ref jl, Marshal.SizeOf(jl)), "job");
      Check(AssignProcessToJobObject(job, pi.hProcess), "assign job");
      ResumeThread(pi.hThread);
      WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
      uint code; GetExitCodeProcess(pi.hProcess, out code);
      return (int)code;
    } catch (Exception e) {
      Console.Error.WriteLine("sandbox: " + e.Message + (e is Win32Exception ? " (" + ((Win32Exception)e).NativeErrorCode + ")" : ""));
      return 125;
    }
  }
}
`;

let helper: string | undefined;

/** Derlenmiş yardımcı (kaynak değişince yeniden derlenir). ponytail: ilk çağrıda eşzamanlı csc (~1-2 sn), sonra önbellekte. */
function sandboxHelper(): string {
  if (helper && fs.existsSync(helper)) return helper;
  const hash = crypto.createHash('sha1').update(SOURCE).digest('hex').slice(0, 10);
  const exe = path.join(os.tmpdir(), `sagent-sandbox-${hash}.exe`);
  if (!fs.existsSync(exe)) {
    const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    if (!fs.existsSync(csc)) throw new Error(t('Kum havuzu derlenemedi: {0} yok (.NET Framework 4)', csc));
    const src = path.join(os.tmpdir(), `sagent-sandbox-${hash}.${process.pid}.cs`),
      tmp = `${src}.exe`;
    fs.writeFileSync(src, SOURCE);
    try {
      execFileSync(csc, ['-nologo', '-O', `-out:${tmp}`, src], { windowsHide: true, timeout: 60_000 });
    } catch (e: any) {
      throw new Error(t('Kum havuzu derlenemedi: {0}', String(e.stdout ?? e.message).trim()));
    } finally {
      fs.rmSync(src, { force: true });
    }
    try {
      fs.renameSync(tmp, exe);
    } catch {
      fs.rmSync(tmp, { force: true });
    } // aynı anda derleyen başka Sagent kazandıysa onunki
  }
  return (helper = exe);
}

/** file+args'ı kum havuzunda çalışacak biçime çevirir: yazma yalnız dirs + kum havuzu TEMP'i. */
export function sandboxed(file: string, args: string[], env: NodeJS.ProcessEnv, dirs: string[]): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (process.platform !== 'win32') throw new Error(t("Kum havuzu yalnız Windows'ta var"));
  const tmp = path.join(os.tmpdir(), 'sagent-sandbox-tmp');
  fs.mkdirSync(tmp, { recursive: true });
  return { file: sandboxHelper(), args: ['--', file, ...args], env: { ...env, TEMP: tmp, TMP: tmp, SAGENT_SB_RW: [...dirs, tmp].join('\n') } };
}
