using Microsoft.Data.Sqlite;
using MindAttic.Deploy.Cli.Services;

namespace MindAttic.Deploy.Cli.Tests;

/// <summary>The CLI's rows in MindAttic.Log, always in a temp database.</summary>
[TestFixture]
[NonParallelizable]
public class DeployLogTests
{
    private string tempRoot = null!;
    private string dbPath = null!;

    [SetUp]
    public void SetUp()
    {
        tempRoot = Path.Combine(Path.GetTempPath(), $"mindattic-deploy-log-{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempRoot);
        dbPath = Path.Combine(tempRoot, "MindAttic.Log.db");
    }

    [TearDown]
    public void TearDown()
    {
        DeployLog.Close();
        SqliteConnection.ClearAllPools();
        Directory.Delete(tempRoot, recursive: true);
    }

    [Test]
    public void RowsCarryTheApplicationCategoryComponentAndRunId()
    {
        Assert.That(DeployLog.Start(dbPath), Is.True);
        DeployLog.For("Cli").Information("started {What}", "list");
        DeployLog.Close();

        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT Application, Category, Message, PropertiesJson, CorrelationId FROM MindAttic_Log";
        using var reader = command.ExecuteReader();
        Assert.That(reader.Read(), Is.True);
        Assert.Multiple(() =>
        {
            Assert.That(reader.GetString(0), Is.EqualTo("MindAttic.Deploy"));
            Assert.That(reader.GetString(1), Is.EqualTo("Cli"));
            Assert.That(reader.GetString(2), Does.StartWith("started"));
            Assert.That(reader.GetString(3), Does.Contain("Component").And.Contain("MindAttic.Deploy"));
            Assert.That(reader.GetString(4), Is.EqualTo(DeployLog.RunId));
        });
    }

    [Test]
    public void ALogThatCannotBeOpened_WarnsOnceAndTheRunGoesOn()
    {
        var blocker = Path.Combine(tempRoot, "a-file");
        File.WriteAllText(blocker, "not a folder");
        var warnings = new StringWriter();

        Assert.That(DeployLog.Start(Path.Combine(blocker, "MindAttic.Log.db"), warnings), Is.False);
        DeployLog.For("Cli").Information("dropped");
        DeployLog.Close();

        Assert.That(warnings.ToString().Trim().Split('\n'), Has.Length.EqualTo(1));
    }

    [Test]
    public void ALockedLog_WarnsOnceAndTheRunGoesOn()
    {
        using var holder = Open();
        using var command = holder.CreateCommand();
        command.CommandText = "CREATE TABLE t (x); BEGIN IMMEDIATE;";
        command.ExecuteNonQuery();
        var warnings = new StringWriter();

        Assert.That(DeployLog.Start(dbPath, warnings), Is.False);
        DeployLog.For("Cli").Information("dropped");

        Assert.That(warnings.ToString().Trim().Split('\n'), Has.Length.EqualTo(1));
    }

    [TestCase("site --slug mindattic.com --dry-run", "site --slug mindattic.com --dry-run")]
    [TestCase("site --slug=mindattic.com", "site --slug mindattic.com")]
    [TestCase("--password topsecret", "--password [argument]")]
    [TestCase("--password=topsecret", "--password [argument]")]
    [TestCase("topsecret", "[argument]")]
    [TestCase("", "(no arguments)")]
    public void DescribeArgs_ShowsOnlyWhatCannotBeASecret(string commandLine, string expected) =>
        Assert.That(DeployLog.DescribeArgs(commandLine.Split(' ', StringSplitOptions.RemoveEmptyEntries)), Is.EqualTo(expected));

    private SqliteConnection Open()
    {
        var connection = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = dbPath, Pooling = false }.ToString());
        connection.Open();
        return connection;
    }
}
