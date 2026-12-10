using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Media;

namespace MagTion;

internal sealed class NoteAppearance
{
    public string Color { get; set; } = "#FFEDBB";
    public int Opacity { get; set; } = 100;
    public int TextScale { get; set; } = 100;
    public bool Frosted { get; set; }
    public bool Paper { get; set; }

    public NoteAppearance Copy() => (NoteAppearance)MemberwiseClone();

    public void Normalize()
    {
        if (Color is not { Length: 7 } || Color[0] != '#' ||
            !uint.TryParse(Color.AsSpan(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out _))
            Color = "#FFEDBB";
        Opacity = Math.Clamp(Opacity, 30, 100);
        TextScale = Math.Clamp(TextScale, 80, 160);
    }

    internal Color BaseColor => (Color)ColorConverter.ConvertFromString(Color);
}

internal sealed class Note
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Title { get; set; } = "";
    public NoteAppearance Appearance { get; set; } = new();
    public Native.Rect Bounds { get; set; }
    public bool Folded { get; set; }
    public bool Hidden { get; set; }
    public bool Archived { get; set; }
    [JsonIgnore] public string Markdown { get; set; } = "";
    [JsonIgnore] public string DisplayTitle => string.IsNullOrWhiteSpace(Title) ? "未命名便签" : Title.Trim();
}

internal sealed class NoteState
{
    public NoteAppearance Defaults { get; set; } = new();
    public bool Snap { get; set; } = true;
    public List<Note> Notes { get; set; } = [];
}

internal sealed record SaveBatch(byte[] State, Dictionary<Guid, string> Bodies);

internal sealed class NoteStore : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        IncludeFields = true
    };

    private readonly FileStream instanceLock;
    private readonly string notesDirectory;
    private readonly string statePath;

    public NoteStore(string directory)
    {
        DirectoryPath = Path.GetFullPath(directory);
        notesDirectory = Path.Combine(DirectoryPath, "notes");
        statePath = Path.Combine(DirectoryPath, "state.json");
        Directory.CreateDirectory(notesDirectory);
        instanceLock = new FileStream(Path.Combine(DirectoryPath, "magtion.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    public string DirectoryPath { get; }

    public NoteState Load()
    {
        var state = ReadState(statePath) ?? ReadState(statePath + ".bak") ?? new NoteState();
        state.Defaults ??= new();
        state.Defaults.Normalize();
        state.Notes = (state.Notes ?? []).Where(note => note is not null && note.Id != Guid.Empty)
            .DistinctBy(note => note.Id).ToList();
        var known = state.Notes.Select(note => note.Id).ToHashSet();
        foreach (string file in Directory.EnumerateFiles(notesDirectory, "*.md"))
        {
            if (Guid.TryParseExact(Path.GetFileNameWithoutExtension(file), "N", out var id) && known.Add(id))
                state.Notes.Add(new Note { Id = id, Title = "恢复的便签", Hidden = true });
        }

        foreach (var note in state.Notes)
        {
            note.Title ??= "";
            note.Appearance ??= new();
            note.Appearance.Normalize();
            string path = BodyPath(note.Id);
            if (File.Exists(path)) note.Markdown = File.ReadAllText(path);
            else if (File.Exists(path + ".bak")) note.Markdown = File.ReadAllText(path + ".bak");
        }
        return state;
    }

    public static SaveBatch Snapshot(NoteState state, HashSet<Guid> changedBodies) =>
        new(JsonSerializer.SerializeToUtf8Bytes(state, JsonOptions),
            state.Notes.Where(note => changedBodies.Contains(note.Id))
                .ToDictionary(note => note.Id, note => note.Markdown));

    public void Save(SaveBatch batch)
    {
        foreach ((Guid id, string markdown) in batch.Bodies)
            AtomicWrite(BodyPath(id), System.Text.Encoding.UTF8.GetBytes(markdown));
        AtomicWrite(statePath, batch.State);
    }

    private static NoteState? ReadState(string path)
    {
        if (!File.Exists(path)) return null;
        try { return JsonSerializer.Deserialize<NoteState>(File.ReadAllBytes(path), JsonOptions); }
        catch (JsonException) { return null; }
    }

    private static void AtomicWrite(string destination, byte[] contents)
    {
        string temporary = destination + ".tmp";
        using (var file = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            file.Write(contents);
            file.Flush(flushToDisk: true);
        }
        if (File.Exists(destination)) File.Replace(temporary, destination, destination + ".bak", true);
        else File.Move(temporary, destination);
    }

    private string BodyPath(Guid id) => Path.Combine(notesDirectory, $"{id:N}.md");

    public void Dispose() => instanceLock.Dispose();
}
