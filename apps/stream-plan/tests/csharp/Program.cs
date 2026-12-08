using System;
using System.IO;
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

// Used only in the Windows ZIP test. Never connects to Streamer.bot.
internal sealed class FakeCph
{
    private readonly string file;
    private readonly JObject arguments;
    internal readonly JArray Events = new JArray();

    internal FakeCph(string file, JObject arguments)
    {
        this.file = file;
        this.arguments = arguments;
    }

    public bool TryGetArg<T>(string name, out T value)
    {
        var token = arguments[name];
        value = token == null ? default(T) : token.ToObject<T>();
        return token != null;
    }

    public T GetGlobalVar<T>(string name, bool persisted) =>
        (T)(object)(File.Exists(file) ? File.ReadAllText(file) : null);

    public void SetGlobalVar(string name, string value, bool persisted) => File.WriteAllText(file, value);
    public void LogWarn(string message) => Console.Error.WriteLine(message);
    public void TriggerCodeEvent(string name, string data) =>
        Events.Add(new JObject { ["eventName"] = name, ["args"] = JObject.Parse(data) });
}

internal static class Program
{
    private static void Main(string[] args)
    {
        Console.InputEncoding = System.Text.Encoding.UTF8;
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        // Simulate concurrent calls from websocket/other actions. CPHInline owns serialization.
        var pending = new List<System.Threading.Tasks.Task>();
        var output = new object();
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            var input = JObject.Parse(line);
            pending.RemoveAll(task => task.IsCompletedSuccessfully);
            pending.Add(System.Threading.Tasks.Task.Run(() => {
                var cph = new FakeCph(args[0], (JObject)input["args"]);
                var action = new CPHInline { CPH = cph };
                bool ok = action.Execute();
                lock (output)
                    Console.WriteLine(new JObject {
                        ["id"] = input["id"], ["ok"] = ok, ["events"] = cph.Events
                    }.ToString(Formatting.None));
            }));
        }
        System.Threading.Tasks.Task.WaitAll(pending.ToArray());
    }
}
