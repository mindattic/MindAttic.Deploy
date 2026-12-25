using Microsoft.Data.Sqlite;
using MindAttic.Log;
using MindAttic.Log.Extensions;
using MindAttic.Vault.Paths;
using Serilog;
using Serilog.Core;

namespace MindAttic.Deploy.Cli.Services;

/// <summary>
/// The CLI's rows in MindAttic.Log: the standalone <c>MindAttic.Log.db</c> Vault assigns MindAttic.Deploy
/// (<see cref="VaultPaths.LoggingDbPath"/>), written through Serilog. The deploys themselves are logged by the engine
/// (<c>src/log.js</c>) into the same database; <see cref="RunId"/> ties the two together. A log that can't be written
/// gives one line on stderr and the run goes on. Nothing logged here is a credential.
/// </summary>
internal static class DeployLog
{
    internal const string Application = "MindAttic.Deploy";
    internal const string Component = "MindAttic.Deploy";

    /// <summary>Overrides the log database (tests point it at a temp file); <c>src/log.js</c> reads the same variable.</summary>
    internal const string DbEnvVar = "MINDATTIC_DEPLOY_LOG_DB";

    /// <summary>Hands <see cref="RunId"/> to the engine, which writes it as its rows' CorrelationId.</summary>
    internal const string RunEnvVar = "MINDATTIC_DEPLOY_RUN";

    /// <summary>How long opening the log waits for another process's lock, in seconds.</summary>
    private const int OpenWaitSeconds = 1;

    /// <summary>How long the process waits at exit for the last rows.</summary>
    private static readonly TimeSpan ExitWait = TimeSpan.FromSeconds(2);

    /// <summary>The CorrelationId of every row this process and the engine runs it starts write.</summary>
    internal static readonly string RunId = Guid.NewGuid().ToString();

    private static Logger? logger;
    private static TextWriter error = Console.Error;
    private static volatile bool interrupted;

    /// <summary>
    /// Opens the log at <paramref name="dbPath"/>, or at <see cref="DbEnvVar"/>'s file, or at the path Vault assigns.
    /// Returns false, after one line on <paramref name="warnings"/> (stderr), when it can't be written.
    /// </summary>
    internal static bool Start(string? dbPath = null, TextWriter? warnings = null)
    {
        Close();
        error = warnings ?? Console.Error;
        try
        {
            var path = dbPath ?? (Environment.GetEnvironmentVariable(DbEnvVar) is { Length: > 0 } p ? p : VaultPaths.LoggingDbPath(Application));
            // The sink drops what it can't write without a word, and waits 30 s for a lock; find out first.
            Probe(path);
            logger = new LoggerConfiguration()
                .MinimumLevel.Information()
                .Enrich.WithProperty("Component", Component)
                .Enrich.WithProperty("CorrelationId", RunId)
                .WriteToMindAtticLog(new MindAtticLogOptions { Application = Application, DbPath = path })
                .CreateLogger();
            return true;
        }
        catch (Exception ex)
        {
            Warn($"logging is off for this run, MindAttic.Log can't be written ({ex.GetBaseException().Message})");
            return false;
        }
    }

    private static void Probe(string path)
    {
        if (Path.GetDirectoryName(path) is { Length: > 0 } folder) Directory.CreateDirectory(folder);
        using var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = path,
            Pooling = false,
            DefaultTimeout = OpenWaitSeconds,
        }.ToString());
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "BEGIN IMMEDIATE; ROLLBACK;";
        command.ExecuteNonQuery();
    }

    /// <summary>
    /// Logs unhandled and unobserved-task exceptions and Ctrl+C, and flushes on every way out, Environment.Exit
    /// included. None of it changes how the process ends.
    /// </summary>
    internal static void WatchProcess()
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
        {
            For("Cli").Fatal(e.ExceptionObject as Exception, "Unhandled exception (terminating: {Terminating})", e.IsTerminating);
            Close();
        };
        TaskScheduler.UnobservedTaskException += (_, e) => For("Cli").Error(e.Exception, "Unobserved task exception");
        Console.CancelKeyPress += (_, e) =>
        {
            interrupted = true;
            For("Cli").Warning("Interrupted with {Key}", e.SpecialKey);
            Close();
        };
        AppDomain.CurrentDomain.ProcessExit += (_, _) => Close();
    }

    /// <summary>
    /// Ctrl+C ends node too, so a caller waiting on it would carry on, to the next target even, while the handler
    /// above writes its row. Once interrupted, this doesn't return: the process ends when that handler is done.
    /// </summary>
    internal static void StopHereIfInterrupted()
    {
        if (interrupted) Thread.Sleep(Timeout.Infinite);
    }

    /// <summary>A logger whose rows carry <paramref name="category"/> as their Category.</summary>
    internal static ILogger For(string category) =>
        ((ILogger?)logger ?? Logger.None).ForContext(Constants.SourceContextPropertyName, category);

    /// <summary>
    /// For an exception filter: logs <paramref name="ex"/> and returns false, so it goes on to Spectre's own handler,
    /// which prints it and exits -1 as before.
    /// </summary>
    internal static bool Failed(Exception ex, string what)
    {
        For("Cli").Error(ex, "{What} failed", what);
        return false;
    }

    /// <summary>
    /// The command line as it may be logged: options by name, the command, and the value of <c>--slug</c>. Any other bare
    /// word could be a pasted secret, so it is only counted.
    /// </summary>
    internal static string DescribeArgs(IReadOnlyList<string> args)
    {
        var shown = new List<string>();
        for (var i = 0; i < args.Count; i++)
        {
            var arg = args[i];
            if (!arg.StartsWith('-'))
            {
                shown.Add(i == 0 && Commands.Contains(arg) ? arg : "[argument]");
                continue;
            }
            var cut = arg.IndexOfAny(['=', ':']);
            var name = cut < 0 ? arg : arg[..cut];
            shown.Add(name);
            if (name == "--slug" && cut >= 0) shown.Add(arg[(cut + 1)..]);
            else if (name == "--slug" && i + 1 < args.Count && !args[i + 1].StartsWith('-')) shown.Add(args[++i]);
            else if (cut >= 0) shown.Add("[argument]");
        }
        return shown.Count == 0 ? "(no arguments)" : string.Join(' ', shown);
    }

    private static readonly HashSet<string> Commands = ["site", "uiux", "package", "app", "all", "list", "version"];

    /// <summary>Writes the queued rows and closes the log, waiting at most <see cref="ExitWait"/>.</summary>
    internal static void Close()
    {
        if (Interlocked.Exchange(ref logger, null) is not { } open) return;
        // A background thread, so a write still waiting on a lock doesn't hold the process.
        var flush = new Thread(open.Dispose) { IsBackground = true, Name = "Log flush" };
        flush.Start();
        if (!flush.Join(ExitWait)) Warn("the last log rows may be missing, MindAttic.Log is busy");
    }

    private static void Warn(string text)
    {
        try { error.WriteLine($"MindAttic.Deploy: {text}"); }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
    }
}
