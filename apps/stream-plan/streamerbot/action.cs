using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

public class CPHInline
{
#if STREAM_PLAN_TEST
    internal FakeCph CPH;
#endif
    private const string Global = "stream_plan.document.v1";
    private const string Event = "stream-plan.api.v1";
    private static readonly object Gate = new object();

    public bool Execute()
    {
        CPH.TryGetArg("requestId", out string requestId);
        CPH.TryGetArg("command", out string command);
        CPH.TryGetArg("payloadJson", out string payload);
        if (!StreamPlan.ValidId(requestId)) requestId = null;

        lock (Gate)
        {
            JObject reply = new JObject { ["apiVersion"] = 1, ["requestId"] = requestId, ["command"] = command };
            if (command == "togglePanel")
            {
                try
                {
                    TogglePanel();
                    reply["ok"] = true;
                }
                catch (Exception error)
                {
                    reply["ok"] = false;
                    reply["code"] = "obs";
                    reply["message"] = error.Message;
                    CPH.LogWarn("STREAM PLAN | API: " + error.Message);
                }
                if (requestId != null) CPH.TriggerCodeEvent(Event, reply.ToString(Formatting.None));
                return (bool)reply["ok"];
            }
            try
            {
                var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                var doc = StreamPlan.Load(CPH.GetGlobalVar<string>(Global, true));
                bool changed = false;
                if (command == "mutate")
                {
                    changed = StreamPlan.Apply(doc, StreamPlan.Parse(payload), now);
                    if (changed) CPH.SetGlobalVar(Global, doc.ToString(Formatting.None), true);
                }
                else if (command != "getState")
                    throw new PlanError("invalid", "Неизвестная команда «Плана эфира».");

                if (changed)
                    CPH.TriggerCodeEvent(Event, new JObject {
                        ["apiVersion"] = 1, ["revision"] = doc["revision"]
                    }.ToString(Formatting.None));
                reply["ok"] = true;
                reply["state"] = StreamPlan.Snapshot(doc);
            }
            catch (PlanError error)
            {
                reply["ok"] = false;
                reply["code"] = error.Code;
                reply["message"] = error.Message;
                if (requestId == null) CPH.LogWarn("STREAM PLAN | API: " + error.Message);
            }
            catch (Exception error)
            {
                reply["ok"] = false;
                reply["code"] = "storage";
                reply["message"] = "Не удалось прочитать или сохранить данные Streamer.bot. Проверьте журнал бота.";
                CPH.LogWarn("STREAM PLAN | API: " + error.GetType().Name);
            }
            if (requestId != null) CPH.TriggerCodeEvent(Event, reply.ToString(Formatting.None));
            return (bool)reply["ok"];
        }
    }

    /// <summary>Hide/show both panel sources by scene item UUID, independent of the canvas.</summary>
    private void TogglePanel()
    {
        var targets = new List<Tuple<string, long>>();
        JObject canvasReply = Obs("GetCanvasList", new JObject());
        foreach (JToken canvas in (JArray)canvasReply["canvases"])
        {
            var sceneRequest = new JObject { ["canvasUuid"] = canvas["canvasUuid"] };
            foreach (JToken scene in (JArray)Obs("GetSceneList", sceneRequest)["scenes"])
            {
                var itemsRequest = new JObject { ["sceneUuid"] = scene["sceneUuid"] };
                foreach (JToken item in (JArray)Obs("GetSceneItemList", itemsRequest)["sceneItems"])
                {
                    string name = (string)item["sourceName"];
                    if (name == "ПЛАН ЭФИРА" || name == "ПЛАН ЭФИРА [V]")
                        targets.Add(Tuple.Create((string)scene["sceneUuid"], (long)item["sceneItemId"]));
                }
            }
        }
        if (targets.Count == 0)
            throw new InvalidOperationException("В OBS не найдены источники «ПЛАН ЭФИРА» и «ПЛАН ЭФИРА [V]».");
        bool visible = false;
        foreach (var target in targets)
        {
            var state = Obs("GetSceneItemEnabled", new JObject {
                ["sceneUuid"] = target.Item1, ["sceneItemId"] = target.Item2
            });
            visible = visible || (bool)state["sceneItemEnabled"];
        }
        foreach (var target in targets)
        {
            Obs("SetSceneItemEnabled", new JObject {
                ["sceneUuid"] = target.Item1, ["sceneItemId"] = target.Item2,
                ["sceneItemEnabled"] = !visible
            });
        }
    }

    private JObject Obs(string requestType, JObject requestData)
    {
        string response = CPH.ObsSendRaw(requestType, requestData.ToString(Formatting.None), 0);
        if (string.IsNullOrWhiteSpace(response))
            throw new InvalidOperationException("OBS не вернул ответ на " + requestType + ".");
        var parsed = JObject.Parse(response);
        var result = parsed["d"] as JObject ?? parsed;
        if ((bool?)result["requestStatus"]?["result"] == false)
            throw new InvalidOperationException("OBS отклонил " + requestType + ".");
        return result["responseData"] as JObject ?? result;
    }
}

internal sealed class PlanError : Exception
{
    internal readonly string Code;
    internal PlanError(string code, string message) : base(message) { Code = code; }
}

internal static class StreamPlan
{
    private const int MaxValue = 999999;
    private const long Window = 600000;
    private const long MaxTime = 253402300799999;
    private const long MaxRevision = 9007199254740991;
    private static readonly Regex IdPattern = new Regex(@"\A[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\z");
    private static readonly string[] ItemFields = { "text", "value", "goal", "checkable", "done", "visible" };

    internal static bool ValidId(string value) => value != null && IdPattern.IsMatch(value);

    internal static JObject Parse(string json)
    {
        try
        {
            using (var reader = new JsonTextReader(new System.IO.StringReader(json ?? "")))
            {
                reader.DateParseHandling = DateParseHandling.None;
                reader.MaxDepth = 24;
                var result = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                Need(!reader.Read());
                return result;
            }
        }
        catch (JsonException) { throw new PlanError("invalid", "Некорректный JSON команды."); }
    }

    internal static JObject Load(string json)
    {
        if (json == null)
            return new JObject {
                ["schema"] = 1, ["revision"] = 0, ["active"] = JValue.CreateNull(),
                ["plans"] = new JArray(), ["phase"] = Phase(0, 0), ["applied"] = new JObject(),
                ["settings"] = new JObject {
                    ["background"] = 60, ["opacity"] = 100, ["showTitle"] = false,
                    ["showSummary"] = false, ["completed"] = "strike", ["auto"] = false,
                    ["pageSize"] = 5, ["interval"] = 8
                }
            };
        try
        {
            var doc = Parse(json);
            if (Integer(doc["schema"], 0, MaxValue) != 1)
                throw new PlanError("schema", "Версия сохранённого «Плана эфира» не поддерживается. Данные сохранены без изменений.");
            Keys(doc, "schema", "revision", "active", "plans", "phase", "applied", "settings");
            ValidateSettings(Object(doc["settings"]));
            Integer(doc["revision"], 0, MaxRevision);
            var active = NullableId(doc["active"]);
            var planIds = new HashSet<string>();
            var itemIds = new HashSet<string>();
            foreach (var entry in Array(doc["plans"]))
            {
                var plan = Object(entry);
                Keys(plan, "id", "title", "items");
                Need(planIds.Add(Id(plan["id"])));
                Text(plan["title"], 100);
                foreach (var item in Array(plan["items"]))
                    Need(itemIds.Add(ValidateItem(Object(item))));
            }
            Need(active == null || planIds.Contains(active));
            var phase = Object(doc["phase"]);
            Keys(phase, "page", "at");
            Integer(phase["page"], 0, Math.Max(0, CountPages(doc) - 1));
            Integer(phase["at"], 0, MaxTime);
            foreach (var property in Object(doc["applied"]).Properties())
            {
                Need(ValidId(property.Name));
                var operation = Object(property.Value);
                Keys(operation, "at", "signature");
                Integer(operation["at"], 0, MaxTime);
                Need(Regex.IsMatch(Text(operation["signature"], 44), @"\A[A-Za-z0-9+/]{43}=\z"));
            }
            return doc;
        }
        catch (PlanError error) when (error.Code != "schema")
        {
            throw new PlanError("storage", "Повреждён JSON stream_plan.document.v1. Восстановите его из резервной копии; данные не сброшены.");
        }
    }

    internal static JObject Snapshot(JObject doc)
    {
        var snapshot = (JObject)doc.DeepClone();
        snapshot.Remove("applied");
        return snapshot;
    }

    internal static bool Apply(JObject doc, JObject operation, long now)
    {
        Keys(operation, "operationId", "operationAt", "baseRevision", "edit");
        var operationId = Id(operation["operationId"]);
        var at = Integer(operation["operationAt"], 0, MaxTime);
        var baseRevision = Integer(operation["baseRevision"], 0, MaxRevision);
        var edit = Object(operation["edit"]);
        string type = Text(edit["type"], 24);
        if (at <= now - Window || at > now + 30000)
            throw new PlanError("expired", "Время операции вышло или часы расходятся. Сверьтесь с текущим состоянием.");
        var revision = (long)doc["revision"];
        var ledger = (JObject)doc["applied"];
        var signature = Fingerprint(edit);
        if (ledger[operationId] is JObject previous)
        {
            Need((long)previous["at"] == at && (string)previous["signature"] == signature);
            return false;
        }
        if (type != "delta" && baseRevision != revision)
            throw new PlanError("conflict", "План изменился. Проверьте актуальные данные перед сохранением черновика.");
        Need(revision < MaxRevision);

        var oldCount = CountPages(doc);
        var oldPage = PageAt(doc, oldCount, now);
        var oldActive = (string)doc["active"];
        var oldSettings = (JObject)doc["settings"];
        Edit(doc, edit, type);
        var count = CountPages(doc);
        var settings = (JObject)doc["settings"];
        if (oldActive != (string)doc["active"])
            doc["phase"] = Phase(0, now);
        else if (type == "page" && count > 1)
            doc["phase"] = Phase((oldPage + (int)edit["step"] + count) % count, now);
        else if (oldCount != count || PagingChanged(oldSettings, settings))
            doc["phase"] = Phase(Math.Max(0, Math.Min(oldPage, count - 1)), now);

        foreach (var entry in ledger.Properties().Where(entry => (long)entry.Value["at"] <= now - Window).ToList())
            entry.Remove();
        ledger[operationId] = new JObject { ["at"] = at, ["signature"] = signature };
        doc["revision"] = revision + 1;
        return true;
    }

    private static void Edit(JObject doc, JObject edit, string type)
    {
        var plans = (JArray)doc["plans"];
        switch (type)
        {
            case "activate":
                Keys(edit, "type", "planId");
                var active = NullableId(edit["planId"]);
                if (active != null) Find(plans, active);
                doc["active"] = edit["planId"];
                return;
            case "createPlan":
                Keys(edit, "type", "planId", "title");
                string id = Id(edit["planId"]);
                Need(!plans.Any(plan => (string)plan["id"] == id));
                plans.Add(new JObject { ["id"] = id, ["title"] = Text(edit["title"], 100), ["items"] = new JArray() });
                return;
            case "settings":
                Keys(edit, "type", "settings");
                ValidateSettings(Object(edit["settings"]));
                doc["settings"] = edit["settings"];
                return;
            case "page":
                Keys(edit, "type", "step");
                Need(Integer(edit["step"], -1, 1) != 0);
                Need(CountPages(doc) > 1);
                return;
        }
        var current = Find(plans, Id(edit["planId"]));
        var items = (JArray)current["items"];
        switch (type)
        {
            case "renamePlan":
                Keys(edit, "type", "planId", "title");
                current["title"] = Text(edit["title"], 100);
                return;
            case "deletePlan":
                Keys(edit, "type", "planId");
                if (JToken.DeepEquals(current["id"], doc["active"]))
                    throw new PlanError("invalid", "Сначала снимите активный план с эфира.");
                current.Remove();
                return;
            case "addItem":
                Keys(edit, "type", "planId", "item");
                var item = Object(edit["item"]);
                string id = ValidateItem(item);
                Need(!plans.SelectMany(plan => (JArray)plan["items"]).Any(row => (string)row["id"] == id));
                items.Add(item);
                return;
        }
        var existing = Find(items, Id(edit["itemId"]));
        switch (type)
        {
            case "order":
                Keys(edit, "type", "planId", "itemId", "step");
                var step = (int)Integer(edit["step"], -1, 1);
                var position = items.IndexOf(existing) + step;
                Need(step != 0 && position >= 0 && position < items.Count);
                existing.Remove();
                items.Insert(position, existing);
                return;
            case "editItem":
                Keys(edit, "type", "planId", "itemId", "fields");
                var fields = Object(edit["fields"]);
                Need(fields.Count > 0 && fields.Properties().All(field => ItemFields.Contains(field.Name)));
                foreach (var field in fields.Properties()) existing[field.Name] = field.Value;
                ValidateItem(existing);
                return;
            case "deleteItem":
                Keys(edit, "type", "planId", "itemId");
                existing.Remove();
                return;
            case "delta":
                Keys(edit, "type", "planId", "itemId", "delta");
                long delta = Integer(edit["delta"], -MaxValue, MaxValue);
                long value = ((long?)existing["value"] ?? 0) + delta;
                Need(delta != 0 && value >= -MaxValue && value <= MaxValue);
                existing["value"] = value;
                return;
            default:
                throw new PlanError("invalid", "Неизвестная операция.");
        }
    }

    private static string ValidateItem(JObject item)
    {
        Keys(item, new[] { "id" }.Concat(ItemFields).ToArray());
        Text(item["text"], 500);
        NullableNumber(item["value"], -MaxValue);
        NullableNumber(item["goal"], 1);
        Boolean(item["visible"]);
        Boolean(item["checkable"]);
        Boolean(item["done"]);
        return Id(item["id"]);
    }

    private static void ValidateSettings(JObject settings)
    {
        Keys(settings, "background", "opacity", "showTitle", "showSummary", "completed", "auto", "pageSize", "interval");
        Need(Integer(settings["background"], 0, 100) % 10 == 0 && Integer(settings["opacity"], 0, 100) % 10 == 0);
        Boolean(settings["showTitle"]);
        Boolean(settings["showSummary"]);
        Boolean(settings["auto"]);
        Need(new[] { "strike", "plain", "hide" }.Contains(Text(settings["completed"], 6)));
        Integer(settings["pageSize"], 1, 50);
        Integer(settings["interval"], 2, 3600);
    }

    private static int CountPages(JObject doc)
    {
        ValidateSettings(Object(doc["settings"]));
        var active = (string)doc["active"];
        var plan = active == null ? null : Find((JArray)doc["plans"], active);
        if (plan == null) return 0;
        bool hide = (string)doc["settings"]["completed"] == "hide";
        int visible = ((JArray)plan["items"]).Count(item =>
            (bool)item["visible"] && !(hide && (bool)item["done"]));
        return (int)Math.Ceiling((double)visible / (int)doc["settings"]["pageSize"]);
    }

    private static int PageAt(JObject doc, int count, long now)
    {
        if (count < 2) return 0;
        var phase = doc["phase"];
        long elapsed = Math.Max(0, now - (long)phase["at"]);
        long ticks = (bool)doc["settings"]["auto"] ? elapsed / ((int)doc["settings"]["interval"] * 1000) : 0;
        return (int)(((int)phase["page"] + ticks) % count);
    }

    private static bool PagingChanged(JObject before, JObject after) =>
        new[] { "auto", "pageSize", "interval" }.Any(key => !JToken.DeepEquals(before[key], after[key]));

    private static JObject Phase(int page, long at) => new JObject { ["page"] = page, ["at"] = at };
    private static JObject Find(JArray entries, string id) =>
        (JObject)entries.FirstOrDefault(entry => (string)entry["id"] == id)
        ?? throw new PlanError("conflict", "Список или пункт уже удалён. Обновите данные.");

    private static string Fingerprint(JObject edit)
    {
        using (var hasher = SHA256.Create())
            return Convert.ToBase64String(hasher.ComputeHash(Encoding.UTF8.GetBytes(edit.ToString(Formatting.None))));
    }

    private static void Keys(JObject value, params string[] keys) =>
        Need(value.Count == keys.Length && keys.All(value.ContainsKey));
    private static JObject Object(JToken value) => value as JObject ?? throw Invalid();
    private static JArray Array(JToken value) => value as JArray ?? throw Invalid();
    private static string Text(JToken value, int max)
    {
        Need(value?.Type == JTokenType.String);
        string text = (string)value;
        Need(text.Length <= max && !string.IsNullOrWhiteSpace(text));
        return text;
    }
    private static string Id(JToken value)
    {
        var id = Text(value, 36);
        Need(ValidId(id));
        return id;
    }
    private static string NullableId(JToken value) => value?.Type == JTokenType.Null ? null : Id(value);
    private static void NullableNumber(JToken value, long min)
    {
        if (value?.Type != JTokenType.Null) Integer(value, min, MaxValue);
    }
    private static long Integer(JToken value, long min, long max)
    {
        Need(value?.Type == JTokenType.Integer && long.TryParse(value.ToString(Formatting.None), out _));
        long number = (long)value;
        Need(number >= min && number <= max);
        return number;
    }
    private static void Boolean(JToken value) => Need(value?.Type == JTokenType.Boolean);
    private static void Need(bool valid)
    {
        if (!valid) throw Invalid();
    }
    private static PlanError Invalid() => new PlanError("invalid", "Некорректные аргументы, ID или диапазон.");
}
