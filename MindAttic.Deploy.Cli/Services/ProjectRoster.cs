using System.Text.Json;
using MindAttic.Deploy.Cli.Models;

namespace MindAttic.Deploy.Cli.Services;

/// <summary>
/// Resolves the MindAttic.Deploy repo root (where projects.json + src/deploy.js live)
/// and loads the canonical registry.
/// </summary>
public sealed class ProjectRoster
{
    public string RepoRoot { get; }
    public DeployConfig Config { get; }

    private ProjectRoster(string repoRoot, DeployConfig config)
    {
        RepoRoot = repoRoot;
        Config = config;
    }

    public static ProjectRoster Load()
    {
        try { return Load(AppContext.BaseDirectory); }
        catch (Exception ex) when (DeployLog.Failed(ex, "Loading projects.json")) { throw; }
    }

    internal static ProjectRoster Load(string startDir)
    {
        var repoRoot = ResolveRepoRoot(startDir);
        var jsonPath = Path.Combine(repoRoot, "projects.json");
        if (!File.Exists(jsonPath))
            throw new FileNotFoundException($"projects.json not found at {jsonPath}");

        var options = new JsonSerializerOptions { AllowTrailingCommas = true, ReadCommentHandling = JsonCommentHandling.Skip };
        var json = File.ReadAllText(jsonPath);
        var config = JsonSerializer.Deserialize<DeployConfig>(json, options)
            ?? throw new InvalidOperationException("projects.json deserialized to null.");

        return new ProjectRoster(repoRoot, config);
    }

    /// <summary>
    /// MINDATTIC_DEPLOY_ROOT env var wins. Otherwise walk up from <paramref name="startDir"/>
    /// looking for projects.json + src/deploy.js, then fall back to the workspace checkout
    /// (&lt;workspace&gt;\MindAttic.Deploy) so the deployed copy under R:\Apps still finds the repo.
    /// </summary>
    internal static string ResolveRepoRoot(string startDir)
    {
        var env = Environment.GetEnvironmentVariable("MINDATTIC_DEPLOY_ROOT");
        if (!string.IsNullOrWhiteSpace(env) && Directory.Exists(env))
            return Path.GetFullPath(env);

        var dir = new DirectoryInfo(startDir);
        while (dir is not null)
        {
            if (IsRepoRoot(dir.FullName))
                return dir.FullName;
            dir = dir.Parent;
        }

        var workspaceCheckout = Path.Combine(ResolveWorkspace(), "MindAttic.Deploy");
        if (IsRepoRoot(workspaceCheckout))
            return Path.GetFullPath(workspaceCheckout);

        throw new InvalidOperationException(
            "Could not locate the MindAttic.Deploy repo root. " +
            "Set MINDATTIC_DEPLOY_ROOT or run from inside the repo.");
    }

    private static bool IsRepoRoot(string dir) =>
        File.Exists(Path.Combine(dir, "projects.json")) &&
        File.Exists(Path.Combine(dir, "src", "deploy.js"));

    /// <summary>
    /// The MindAttic workspace the way setup recorded it: MINDATTIC_WORKSPACE, then
    /// %LOCALAPPDATA%\MindAttic\Setup\setup.json "Workspace", then D:\Projects\MindAttic.
    /// </summary>
    private static string ResolveWorkspace()
    {
        var env = Environment.GetEnvironmentVariable("MINDATTIC_WORKSPACE");
        if (!string.IsNullOrWhiteSpace(env))
            return env;

        var setupPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MindAttic", "Setup", "setup.json");
        try
        {
            if (File.Exists(setupPath))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(setupPath));
                if (doc.RootElement.TryGetProperty("Workspace", out var ws) &&
                    ws.ValueKind == JsonValueKind.String &&
                    !string.IsNullOrWhiteSpace(ws.GetString()))
                {
                    return ws.GetString()!;
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
        }
        return @"D:\Projects\MindAttic";
    }
}
