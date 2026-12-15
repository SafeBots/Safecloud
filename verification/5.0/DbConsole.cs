// Optional Windows console test in a separate, disposable console.
// First argument is an empty, private local directory. Second is the absolute
// path to the Windows Client. The trial creates synthetic data and a local key.
// Refuse to interrupt a console shared with other applications.
using System;
using System.Runtime.InteropServices;
using System.IO;
using System.Diagnostics;
using System.Text.RegularExpressions;
class DbConsole {
  public delegate bool Handler(uint code);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetConsoleCtrlHandler(Handler handler,bool set);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GenerateConsoleCtrlEvent(uint code,uint group);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern uint GetConsoleProcessList([Out] uint[] ids,uint n);
  static string path;
  static string exe;
  static Handler guard = Handle;
  static bool Handle(uint reason) { return reason == 0; }
  static void Log(string text) { File.AppendAllText(path, text + "\n"); }
  static void Require(bool yes, string msg) { if (!yes) throw new InvalidOperationException(msg); }
  static Process Open (string op,string args) {
    var si=new ProcessStartInfo(exe,"db "+op+" --dir \"Trial Data\" --key-file owner.key "+args);
    si.WorkingDirectory=Directory.GetCurrentDirectory();
    si.UseShellExecute=false;
    si.RedirectStandardOutput=true;
    si.RedirectStandardError=true;
    return Process.Start(si);
  }
  static string One(string op, string args) {
    using(var p=Open(op,args)){
       try {
         Require(p.WaitForExit(20000),"Command timeout");
         Require(p.ExitCode==0,op+" failed "+p.ExitCode);
         return p.StandardOutput.ReadToEnd().Trim();
       } finally { if(!p.HasExited)p.Kill(); }
    }
  }
  static void Cycle(int i) {
    using(var db=Open("serve","--port 0 --login-port 0")) {
      try {
        var info=db.StandardOutput.ReadLineAsync();
        Require(info.Wait(22000) && info.Result!=null, "No database startup message");
        Require(info.Result.Contains("\"host\":\"127.0.0.1\""), "Incorrect DB host");
        Require(Regex.IsMatch(info.Result,"\"port\":[1-9][0-9]+"), "Incorrect DB endpoint");
        Require(Regex.IsMatch(info.Result,"\"loginPort\":[1-9][0-9]+"), "Incorrect sign-in endpoint");
        Log("PASS two private DB endpoints started in cycle "+i);
        uint[] ids=new uint[6];
        uint n=GetConsoleProcessList(ids,6);
        Require(n==2 && Array.IndexOf(ids,(uint)db.Id)>=0 && Array.IndexOf(ids,(uint)Process.GetCurrentProcess().Id)>=0,
                  "Expected a dedicated test console, count "+n);
        Require(GenerateConsoleCtrlEvent(0,0),"Ctrl-C failed");
        Require(db.WaitForExit(15000),"Ctrl-C timeout");
        Require(db.ExitCode==0,"Incorrect DB exit "+db.ExitCode);
        Log("PASS dedicated console Ctrl-C clean exit in cycle "+i);
      } finally { if(!db.HasExited)db.Kill(); }
    }
  }
  static int Main(string[] args) {
    if (args.Length != 2 || !Directory.Exists(args[0]) || !File.Exists(args[1])
       || Directory.GetFileSystemEntries(args[0]).Length != 0) return 2;
    args[0]=Path.GetFullPath(args[0]);
    args[1]=Path.GetFullPath(args[1]);
    Directory.SetCurrentDirectory(args[0]);
    path=Path.Combine(args[0],"result.log");
    exe=args[1];
    try {
      Require(!File.Exists(path),"use an empty directory");
      string init=One("init","--name trial");
      string id=Regex.Match(init,"[0-9a-f]{64}").Value;
      Require(id.Length==64,"Missing trial id");
      Log("PASS initialized a new DB");
      Require(SetConsoleCtrlHandler(guard,true),"test console unavailable");
      for(int i=1;i<=2;i++){
        Cycle(i);
        Require(One("list","").Contains(id),"Different trial id");
      }
      Log("PASS database id retained and writer available after two restarts");
      return 0;
    } catch(Exception error) { Log("FAIL "+error.Message); return 1; }
  }
}
