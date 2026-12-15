using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Reflection;
[assembly: AssemblyTitle("Safecloud")]
[assembly: AssemblyProduct("Safecloud")]
[assembly: AssemblyDescription("Safecloud desktop Client")]
internal static class Launcher {
    [STAThread]
    private static int Main() {
        try {
            string dir = AppDomain.CurrentDomain.BaseDirectory;
            // Resolve the sibling from the executable's own folder. This also
            // avoids passing an apostrophe in a profile name through Mono's
            // executable-name parser. Never resolve the Client via PATH.
            Directory.SetCurrentDirectory(dir);
            const string sibling = @".\safecloud-client.exe";
            if (!File.Exists(sibling))
                throw new FileNotFoundException("Keep safecloud-client.exe next to Safecloud.exe. Extract the full Safecloud package first.");
            var info = new ProcessStartInfo(sibling);
            info.WorkingDirectory = dir;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            // A GUI process started by Explorer may have no console handles.
            // Give Node valid pipes and drain stdout without writing launch data.
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            using (var client = Process.Start(info)) {
                client.BeginOutputReadLine();
                string errors = client.StandardError.ReadToEnd();
                client.WaitForExit();
                if (client.ExitCode == 0) return 0;
                throw new InvalidOperationException(errors.Length > 0 ? errors.Trim() : "The Client stopped unexpectedly.");
            }
        } catch (Exception e) {
            MessageBox.Show(e.Message, "Safecloud", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
