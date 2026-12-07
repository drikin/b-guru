using System.Text;

namespace BguruChat.Core;

/// <summary>
/// 会員を名前で探す（2026-12-07 オーナー決定「全員の一覧を最初から出さない（補完は可）」）。サーバは
/// GET /api/agent/members?q=…&amp;limit=20 で名前に合う人だけを返す。答えは 60 秒・50 件まで覚え、答えを待つ間は
/// 前に打った短い名前の答えを絞って出す（native/shared/MemberSearchLogic.swift と同じ決まり）。
/// 打つのが止まってから聞く（150 ms）のと古い問い合わせの取り消しは画面（ChatView）が行う。
/// </summary>
public sealed class MemberSearch(IChatApi api, Func<DateTime>? now = null)
{
    public const int DebounceMs = 150;
    public const int Limit = 20;
    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(60);
    public const int MaxEntries = 50;

    private readonly Func<DateTime> now = now ?? (() => DateTime.UtcNow);
    private readonly Dictionary<string, (DateTime At, List<Member> List)> entries = [];
    private readonly LinkedList<string> order = new();
    private readonly Dictionary<string, Member> known = [];

    /// <summary>サーバの memberSearchKey と同じ: NFKC（全角半角を同じに）・小文字・空白（全角も）を除く。</summary>
    public static string Key(string s) =>
        new(s.Normalize(NormalizationForm.FormKC).ToLowerInvariant().Where(c => !char.IsWhiteSpace(c) && c != '　').ToArray());

    /// <summary>重ならないように（user_id で）つなぐ。先に出た方を残す。</summary>
    public static List<Member> Merged(params IEnumerable<Member>[] lists)
    {
        var seen = new HashSet<string>();
        return lists.SelectMany(l => l).Where(m => seen.Add(m.UserId)).ToList();
    }

    /// <summary>これまでに見つかった人（「@」だけのときに出す・全員ではない）。</summary>
    public List<Member> Known => known.Values.OrderBy(m => m.Name, StringComparer.Ordinal).ToList();

    /// <summary>いま分かっている q の候補（覚えた答え、無ければ短い名前の答えを絞ったもの、無ければ見つかった人）。</summary>
    public List<Member> Current(string query)
    {
        var key = Key(query);
        if (key.Length == 0) return Known;
        if (entries.TryGetValue(key, out var e)) return e.List;
        return Interim(key) ?? Known.Where(m => Key(m.Name).Contains(key, StringComparison.Ordinal)).ToList();
    }

    /// <summary>q の答えを覚えていない（または 60 秒より古い）ので聞くべきか。</summary>
    public bool NeedsFetch(string query)
    {
        var key = Key(query);
        return key.Length > 0 && (!entries.TryGetValue(key, out var e) || now() - e.At >= Ttl);
    }

    /// <summary>サーバに聞いて覚える。新しい答えを覚えたら true。</summary>
    public async Task<bool> FetchAsync(string query, CancellationToken ct = default)
    {
        if (!NeedsFetch(query)) return false;
        // 呼んだスレッド（UI）に戻ってから覚える（Current と同じスレッドで触る）
        var list = await api.SearchMembersAsync(query.Trim(), Limit, ct);
        ct.ThrowIfCancellationRequested();
        Put(Key(query), list);
        return true;
    }

    /// <summary>覚える（テストからも）。</summary>
    public void Put(string key, List<Member> list)
    {
        entries[key] = (now(), list);
        order.Remove(key);
        order.AddLast(key);
        while (order.Count > MaxEntries)
        {
            entries.Remove(order.First!.Value);
            order.RemoveFirst();
        }
        foreach (var m in list) if (m.UserId.Length > 0 && m.Name.Length > 0) known[m.UserId] = m;
    }

    public int Count => entries.Count;

    private List<Member>? Interim(string key)
    {
        var k = key;
        while (k.Length > 0)
        {
            k = k[..^1];
            if (entries.TryGetValue(k, out var e)) return e.List.Where(m => Key(m.Name).Contains(key, StringComparison.Ordinal)).ToList();
        }
        return null;
    }
}
