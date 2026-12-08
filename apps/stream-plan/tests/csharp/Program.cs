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
    public string ObsSendRaw(string requestType, string requestData, int connection) =>
        FakeObs.Handle(requestType, requestData);
}

// Minimal OBS state for the panel toggle; it mirrors the obs-websocket envelope.
internal static class FakeObs
{
    private sealed class Item
    {
        internal string SceneUuid = "";
        internal long SceneItemId;
        internal string SourceName = "";
        internal bool Enabled;
    }

    private static readonly object Gate = new object();
    private static readonly List<Item> Items = new List<Item>
    {
        new Item { SceneUuid = "main-scene", SceneItemId = 60, SourceName = "ПЛАН ЭФИРА", Enabled = true },
        new Item { SceneUuid = "vertical-scene", SceneItemId = 33, SourceName = "ПЛАН ЭФИРА [V]", Enabled = true },
    };
    private static readonly Dictionary<string, string> SceneCanvas = new Dictionary<string, string>
    {
        ["main-scene"] = "main-canvas",
        ["vertical-scene"] = "vertical-canvas",
    };

    internal static string Handle(string requestType, string requestData)
    {
        lock (Gate)
        {
            var data = JObject.Parse(string.IsNullOrWhiteSpace(requestData) ? "{}" : requestData);
            switch (requestType)
            {
                case "GetCanvasList":
                    return Envelope(new JObject
                    {
                        ["canvases"] = new JArray(
                            new JObject { ["canvasName"] = "Main", ["canvasUuid"] = "main-canvas" },
                            new JObject { ["canvasName"] = "Aitum Vertical", ["canvasUuid"] = "vertical-canvas" })
                    }).ToString(Formatting.None);
                case "GetSceneList":
                    var scenes = new JArray();
                    foreach (var pair in SceneCanvas)
                        if (pair.Value == (string)data["canvasUuid"])
                            scenes.Add(new JObject { ["sceneName"] = "🕹️ GAME", ["sceneUuid"] = pair.Key });
                    return Envelope(new JObject { ["scenes"] = scenes }).ToString(Formatting.None);
                case "GetSceneItemList":
                    var list = new JArray();
                    foreach (var item in Items)
                        if (item.SceneUuid == (string)data["sceneUuid"])
                            list.Add(new JObject
                            {
                                ["sceneItemId"] = item.SceneItemId,
                                ["sourceName"] = item.SourceName,
                                ["sceneItemEnabled"] = item.Enabled
                            });
                    return Envelope(new JObject { ["sceneItems"] = list }).ToString(Formatting.None);
                case "GetSceneItemEnabled":
                    var current = Find((string)data["sceneUuid"], (long)data["sceneItemId"]);
                    return current == null
                        ? Error(requestType, 600)
                        : Envelope(new JObject { ["sceneItemEnabled"] = current.Enabled }).ToString(Formatting.None);
                case "SetSceneItemEnabled":
                    var target = Find((string)data["sceneUuid"], (long)data["sceneItemId"]);
                    if (target == null) return Error(requestType, 600);
                    target.Enabled = (bool)data["sceneItemEnabled"];
                    return Envelope(null).ToString(Formatting.None);
                default:
                    return Error(requestType, 204);
            }
        }
    }

    private static Item Find(string scene, long id)
    {
        foreach (var item in Items)
            if (item.SceneUuid == scene && item.SceneItemId == id)
                return item;
        return null;
    }

    private static JObject Envelope(JObject responseData)
    {
        JToken payload = responseData == null ? JValue.CreateNull() : responseData;
        return new JObject
        {
            ["requestType"] = "FakeObs",
            ["requestStatus"] = new JObject { ["result"] = true, ["code"] = 100 },
            ["responseData"] = payload,
        };
    }

    private static string Error(string requestType, int code) => new JObject
    {
        ["requestType"] = requestType,
        ["requestStatus"] = new JObject { ["result"] = false, ["code"] = code },
        ["responseData"] = JValue.CreateNull(),
    }.ToString(Formatting.None);

    internal static JArray Snapshot()
    {
        lock (Gate)
        {
            var result = new JArray();
            foreach (var item in Items)
                result.Add(new JObject
                {
                    ["sceneUuid"] = item.SceneUuid,
                    ["sceneItemId"] = item.SceneItemId,
                    ["sourceName"] = item.SourceName,
                    ["enabled"] = item.Enabled
                });
            return result;
        }
    }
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
                        ["id"] = input["id"], ["ok"] = ok, ["events"] = cph.Events,
                        ["obs"] = FakeObs.Snapshot()
                    }.ToString(Formatting.None));
            }));
        }
        System.Threading.Tasks.Task.WaitAll(pending.ToArray());
    }
}
