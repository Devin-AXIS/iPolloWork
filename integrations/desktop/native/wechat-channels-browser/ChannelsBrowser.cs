using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Thread = System.Threading.Thread;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class ChannelsBrowser : Form
{
    private const string Entry = "https://channels.weixin.qq.com/platform/";
    private readonly WebView2 browser = new WebView2();
    private readonly Timer poll = new Timer { Interval = 1500 };
    private readonly TextWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly string userData;
    private readonly string probe;
    private string previous;
    private bool reading;

    private ChannelsBrowser(string userData)
    {
        this.userData = userData;
        probe = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "identity.js"));
        Text = "iPolloWork · 视频号助手";
        var windowIcon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Icon = windowIcon;
        Width = 1080;
        Height = 800;
        MinimumSize = new Size(620, 500);
        StartPosition = FormStartPosition.CenterScreen;
        browser.Dock = DockStyle.Fill;
        Controls.Add(browser);
        Shown += Start;
        FormClosed += delegate
        {
            poll.Dispose();
            browser.Dispose();
            output.Dispose();
            if (windowIcon != null) windowIcon.Dispose();
        };
    }

    private static bool Allowed(string url)
    {
        Uri target;
        return Uri.TryCreate(url, UriKind.Absolute, out target) && target.Scheme == "https"
            && target.IsDefaultPort && target.UserInfo.Length == 0
            && (target.Host == "weixin.qq.com" || target.Host.EndsWith(".weixin.qq.com", StringComparison.Ordinal));
    }

    private async void Start(object sender, EventArgs args)
    {
        // The desktop owns this process. Its command pipe also closes the view if the owner exits.
        new Thread(() =>
        {
            for (;;)
            {
                var command = Console.ReadLine();
                if (command == "raise") BeginInvoke((Action)(() =>
                {
                    if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                    Activate();
                }));
                if (command != null && command != "close") continue;
                BeginInvoke((Action)Close);
                return;
            }
        }) { IsBackground = true }.Start();
        try
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, userData);
            if (IsDisposed) return;
            await browser.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;
            var view = browser.CoreWebView2;
            view.Settings.AreHostObjectsAllowed = false;
            view.Settings.IsWebMessageEnabled = false;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.IsPasswordAutosaveEnabled = false;
            view.Settings.IsGeneralAutofillEnabled = false;
            view.PermissionRequested += delegate(object _, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
            view.DownloadStarting += delegate(object _, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
            view.NewWindowRequested += delegate(object _, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                if (Allowed(e.Uri)) view.Navigate(e.Uri);
            };
            view.NavigationStarting += delegate(object _, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = !Allowed(e.Uri); };
            view.Navigate(Entry);
            poll.Tick += Inspect;
            poll.Start();
        }
        catch (Exception)
        {
            if (!IsDisposed) { output.WriteLine("{\"kind\":\"unavailable\"}"); Close(); }
        }
    }

    private async void Inspect(object sender, EventArgs args)
    {
        var address = browser.Source;
        if (reading || IsDisposed || address == null || address.Host != "channels.weixin.qq.com") return;
        reading = true;
        try
        {
            var result = await browser.ExecuteScriptAsync(probe);
            if (IsDisposed || browser.Source != address || result == previous) return;
            previous = result;
            if (result != "null") output.WriteLine(result);
        }
        catch (InvalidOperationException) { }
        catch (IOException) { if (!IsDisposed) Close(); }
        finally { reading = false; }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 1 || !Path.IsPathRooted(args[0])) return;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new ChannelsBrowser(args[0]));
    }
}
