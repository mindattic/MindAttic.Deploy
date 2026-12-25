using System.Diagnostics;
using MindAttic.Deploy.Cli.Commands;
using MindAttic.Deploy.Cli.Services;
using Serilog.Events;
using Spectre.Console.Cli;

DeployLog.WatchProcess();
DeployLog.Start();
var version = typeof(VersionCommand).Assembly.GetName().Version?.ToString(3);
DeployLog.For("Cli").Information("MindAttic.Deploy {Version:l} started: {Arguments:l}", version, DeployLog.DescribeArgs(args));
var clock = Stopwatch.StartNew();

// CommandApp<T> with a typed default eats top-level options before any command-name lookup,
// so `--version` / `-v` would fall through to the menu unless we short-circuit here.
if (args.Length == 1 && (args[0] == "--version" || args[0] == "-v"))
{
    return Ended(new VersionCommand().Execute(null!));
}

var app = new CommandApp<MainMenuCommand>();

app.Configure(config =>
{
    config.SetApplicationName("MindAttic.Deploy");

    config.AddCommand<SiteCommand>("site")
        .WithDescription("Deploy a root site (verbatim FTPS upload).")
        .WithExample("site", "--slug", "mindattic.com")
        .WithExample("site", "--slug", "mindattic.com", "--dry-run")
        .WithExample("site", "--slug", "mindattic.com", "--no-link")
        .WithExample("site", "--all");

    config.AddCommand<UiuxCommand>("uiux")
        .WithAlias("package")
        .WithDescription("Publish MindAttic.Components (tag + push MindAttic.Components; pin, commit + push each site repo), verify the CDN, then deploy every linked site.")
        .WithExample("uiux")
        .WithExample("uiux", "--dry-run")
        .WithExample("uiux", "--with-tests");

    config.AddCommand<AppCommand>("app")
        .WithDescription("Deploy a Blazor / GitHub-Actions-driven app.")
        .WithExample("app", "--slug", "prose")
        .WithExample("app", "--slug", "prose", "--dry-run")
        .WithExample("app", "--all");

    config.AddCommand<AllCommand>("all")
        .WithDescription("Deploy every root site and app (non-interactive).")
        .WithExample("all")
        .WithExample("all", "--dry-run");

    config.AddCommand<ListCommand>("list")
        .WithDescription("Print every deploy target (sites, apps) with slugs + status.");

    config.AddCommand<VersionCommand>("version")
        .WithAlias("--version")
        .WithDescription("Print version and exe path.");
});

return Ended(await app.RunAsync(args));

// Logs how the run ended and passes its exit code on; an exception that gets past here is DeployLog.WatchProcess's.
int Ended(int code)
{
    DeployLog.For("Cli").Write(code == 0 ? LogEventLevel.Information : LogEventLevel.Error,
        "Run ended with exit code {ExitCode} after {Seconds} s", code, Math.Round(clock.Elapsed.TotalSeconds, 1));
    DeployLog.Close();
    return code;
}
