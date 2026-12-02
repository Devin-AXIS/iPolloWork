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
    private const string CommentReadMarker = "/micro/interaction/cgi-bin/mmfinderassistant-bin/comment/update_feed_comment";
    private const int WindowNoActivate = 0x08000000; // WS_EX_NOACTIVATE
    private readonly WebView2 browser = new WebView2();
    private readonly Timer poll = new Timer { Interval = 1500 };
    private readonly TextWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly string userData;
    private readonly string probe;
    private readonly bool automation;
    private readonly bool readComments;
    private string previous;
    private bool reading;

    protected override bool ShowWithoutActivation
    {
        get { return automation || base.ShowWithoutActivation; }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            if (automation) parameters.ExStyle |= WindowNoActivate;
            return parameters;
        }
    }

    private ChannelsBrowser(string userData, bool automation, bool readComments)
    {
        this.userData = userData;
        this.automation = automation;
        this.readComments = readComments;
        probe = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "identity.js"));
        Text = "iPolloWork · 视频号助手";
        var windowIcon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Icon = windowIcon;
        Width = 1080;
        Height = 800;
        MinimumSize = new Size(620, 500);
        StartPosition = FormStartPosition.CenterScreen;
        if (automation) { ShowInTaskbar = false; Opacity = 0; }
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
                if (automation && command != null && command.StartsWith("work ", StringComparison.Ordinal))
                {
                    var request = command;
                    BeginInvoke((Action)(() => ExecuteWork(request)));
                    continue;
                }
                if (!automation && command == "raise") BeginInvoke((Action)(() =>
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
            if (readComments)
            {
                // The platform's comment view otherwise marks the selected work's comments read when it loads.
                view.AddWebResourceRequestedFilter("https://channels.weixin.qq.com" + CommentReadMarker + "*",
                    CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
                view.WebResourceRequested += delegate(object _, CoreWebView2WebResourceRequestedEventArgs e)
                {
                    Uri requested;
                    if (Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out requested) && requested.AbsolutePath == CommentReadMarker)
                        e.Response = environment.CreateWebResourceResponse(null, 403, "Read only", "Cache-Control: no-store");
                };
            }
            view.NewWindowRequested += delegate(object _, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                if (Allowed(e.Uri)) view.Navigate(e.Uri);
            };
            view.NavigationStarting += delegate(object _, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = !Allowed(e.Uri); };
            view.Navigate(Entry);
            if (automation) output.WriteLine("ready");
            else
            {
                poll.Tick += Inspect;
                poll.Start();
            }
        }
        catch (Exception)
        {
            if (!IsDisposed) { output.WriteLine("{\"kind\":\"unavailable\"}"); Close(); }
        }
    }

    // Private desktop pipe. The renderer has no bridge, and work commands only
    // start in the official Channels page of this profile.
    private async void ExecuteWork(string request)
    {
        try
        {
            var parts = request.Split(new[] { ' ' }, 4);
            if (parts.Length != 4 || request.Length > 262144) throw new InvalidOperationException();
            var view = browser.CoreWebView2;
            var input = Encoding.UTF8.GetString(Convert.FromBase64String(parts[3]));
            string result;
            if (parts[2] == "navigate")
            {
                Uri requested;
                if (!Allowed(input) || !Uri.TryCreate(input, UriKind.Absolute, out requested)
                    || requested.Host != "channels.weixin.qq.com") throw new InvalidOperationException();
                view.Navigate(input);
                result = "true";
            }
            else
            {
                var address = browser.Source;
                if (address == null || address.Host != "channels.weixin.qq.com") throw new InvalidOperationException();
                if (parts[2] == "identity") result = await browser.ExecuteScriptAsync(probe);
                else if (parts[2] == "page") result = await browser.ExecuteScriptAsync(input);
                else if (parts[2] == "resolveUpload") result = await view.CallDevToolsProtocolMethodAsync("Runtime.evaluate", input);
                else if (parts[2] == "releaseUpload") result = await view.CallDevToolsProtocolMethodAsync("Runtime.releaseObjectGroup", input);
                else if (parts[2] == "upload") result = await view.CallDevToolsProtocolMethodAsync("DOM.setFileInputFiles", input);
                else if (parts[2] == "type") result = await view.CallDevToolsProtocolMethodAsync("Input.insertText", input);
                else throw new InvalidOperationException();
            }
            output.WriteLine("answer " + parts[1] + " " + Convert.ToBase64String(Encoding.UTF8.GetBytes(result)));
        }
        catch (Exception)
        {
            var parts = request.Split(new[] { ' ' }, 3);
            if (!IsDisposed && parts.Length >= 2) output.WriteLine("answer " + parts[1] + " -");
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
        var readComments = args.Length == 3 && args[2] == "--read-comments";
        var automation = (args.Length == 2 || readComments) && args[1] == "--automation";
        if ((args.Length != 1 && !automation) || !Path.IsPathRooted(args[0])) return;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new ChannelsBrowser(args[0], automation, readComments));
    }
}
