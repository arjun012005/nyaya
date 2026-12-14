import React, { useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, ArrowUp, Check, ChevronRight, CircleAlert, Clock, Columns3, GitCompareArrows, ListChecks, Merge, MessageSquarePlus, Pencil, ShieldAlert, StickyNote, X } from "lucide-react";
import { api } from "../api.js";
import { AiBadge, Cite, ErrorNote, LawCite, Notice, Working, fmtDate, fmtUsd, passageLabel, shortName, useAction, useCase, useTracked } from "../ui.jsx";

const SUGGEST = {
  prosecution: ["What did Linda Park say about seeing the suspect's face?", "When did Officer Reyes arrive on scene?", "What property was reported missing, and what was recovered?", "Is there any evidence placing Hale inside the residence?"],
  professional: ["When did Whitcomb learn of the HR complaint?", "What documentation of performance problems exists?", "What happened between the complaint and the termination?", "Was the HR investigation completed?"],
};

const PROPOSAL = {
  add_event: { icon: Clock, label: "Timeline event", tab: "timeline", fields: [["title", "Title"], ["time", "Time (HH:MM)"], ["date", "Date (YYYY-MM-DD)"]] },
  add_assertion: { icon: ListChecks, label: "Assertion", tab: "assertions", fields: [["text", "Assertion", true], ["attributedTo", "Attributed to"]] },
  flag_contradiction: { icon: GitCompareArrows, label: "Contradiction", tab: "contradictions", fields: [["description", "How the passages differ", true]] },
  add_table_column: { icon: Columns3, label: "Review table column", tab: "tables", fields: [["label", "Column label"], ["question", "Question asked of each source", true]] },
  add_board_note: { icon: StickyNote, label: "Board note", tab: "board", fields: [["text", "Note", true]] },
  flag_for_disclosure_review: { icon: ShieldAlert, label: "Disclosure review", tab: "disclosures", fields: [["note", "Note for the reviewing attorney", true]] },
  edit_event: { icon: Pencil, label: "Edit timeline event", tab: "timeline", fields: [["title", "Title (empty = unchanged)"], ["time", "Time (HH:MM, empty = unchanged)"], ["date", "Date (YYYY-MM-DD, empty = unchanged)"]] },
  edit_assertion: { icon: Pencil, label: "Edit assertion", tab: "assertions", fields: [["text", "Corrected wording", true]] },
  merge_events: { icon: Merge, label: "Merge duplicate events", tab: "timeline", fields: [["reason", "Reason recorded with the merge"]] },
  remove_item: { icon: Archive, label: "Remove (recoverable)", tab: null, fields: [["reason", "Reason recorded with the removal", true]] },
};
const REMOVE_TAB = { events: "timeline", assertions: "assertions", contradictions: "contradictions" };

// What the change does to the existing item: old value struck through, new in bold.
function ProposalDiff({ p }) {
  const b = p.before;
  if (!b) return null;
  if (p.type === "edit_event") {
    return <div className="proposal-diff">{Object.keys(b).map((k) => <div key={k}><span className="k">{k}</span><del>{b[k] || "(none)"}</del> → <ins>{p.payload[k]}</ins></div>)}</div>;
  }
  if (p.type === "edit_assertion") return <div className="proposal-diff"><div><del>{b.text}</del></div><div><ins>{p.payload.text}</ins></div></div>;
  if (p.type === "merge_events") {
    return (
      <div className="proposal-diff">
        <div><span className="k">Keeps</span>{b.keep.time || "--:--"} · {b.keep.title}</div>
        <div><span className="k">Folds in</span><del>{b.merge.time || "--:--"} · {b.merge.title}</del> <span className="faint tiny">(its citations move to the kept event; recoverable)</span></div>
      </div>
    );
  }
  if (p.type === "remove_item") return <div className="proposal-diff"><div><del>{b.label}</del> <span className="faint tiny">(hidden from the case, kept on record, can be restored)</span></div><div><span className="k">Reason</span>{p.payload.reason}</div></div>;
  return null;
}

const threadKey = (caseId) => `nyaya.thread.${caseId}`;

function ago(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ProposalCard({ m, p, onDecided }) {
  const ctx = useCase();
  const meta = PROPOSAL[p.type];
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState({});
  const [dismissing, setDismissing] = useState(false);
  const [note, setNote] = useState("");
  const { busy, error, run } = useAction();
  const Icon = meta?.icon ?? CircleAlert;
  const decide = (action) => run(async () => {
    const out = await api.post(`/api/messages/${m.id}/proposals/${p.id}`, { action, edits: action === "approve" ? edits : undefined, note });
    onDecided(m.id, out);
    if (action === "approve") ctx.reload();
  });
  const val = (k) => edits[k] ?? p.payload[k] ?? "";

  return (
    <div className={`proposal ${p.status}`}>
      <div className="proposal-head">
        <span className="proposal-icon"><Icon aria-hidden /></span>
        <div className="proposal-main">
          <div className="eyebrow">Nyaya proposes · {meta?.label ?? p.type}</div>
          <div className="proposal-summary">{p.summary}</div>
          {p.reason && <div className="proposal-reason">{p.reason}</div>}
          <ProposalDiff p={p} />
          {p.passageIds?.length > 0 && <div className="proposal-cites">{p.passageIds.map((id) => <Cite key={id} id={id} compact />)}</div>}
        </div>
      </div>
      {p.status === "pending" && editing && (
        <div className="proposal-edit">
          {meta.fields.map(([k, lbl, long]) => (
            <label className="field" key={k}>{lbl}
              {long ? <textarea rows={2} value={val(k)} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} />
                : <input value={val(k)} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} />}
            </label>
          ))}
        </div>
      )}
      {p.status === "pending" && dismissing && (
        <div className="proposal-edit">
          <label className="field">Why not? (optional)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. already covered, wrong passage" /></label>
        </div>
      )}
      <ErrorNote error={error} />
      {p.status === "pending" ? (
        <div className="proposal-actions">
          {dismissing ? (
            <>
              <button className="btn sm" disabled={busy} onClick={() => decide("dismiss")}><X />Dismiss</button>
              <button className="btn sm ghost" onClick={() => setDismissing(false)}>Cancel</button>
            </>
          ) : (
            <>
              <button className="btn sm primary" disabled={busy} onClick={() => decide("approve")}><Check />{editing ? "Approve with edits" : "Approve"}</button>
              {!editing && meta?.fields?.length > 0 && <button className="btn sm" disabled={busy} onClick={() => setEditing(true)}><Pencil />Edit</button>}
              <button className="btn sm ghost" disabled={busy} onClick={() => setDismissing(true)}>Dismiss</button>
              <span className="ml-auto faint tiny">Nothing changes until you approve</span>
            </>
          )}
        </div>
      ) : (
        <div className="proposal-status">
          {p.status === "approved" ? <Check aria-hidden /> : <X aria-hidden />}
          <span>{p.status === "approved" ? "Approved" : "Dismissed"}{p.edited ? " with edits" : ""} by {p.decidedBy} · {fmtDate(p.decidedAt)}{p.note ? ` · “${p.note}”` : ""}</span>
          {p.status === "approved" && (meta?.tab || REMOVE_TAB[p.payload?.collection]) && <a className="ml-auto" href={`#/case/${ctx.c.id}/${meta.tab ?? REMOVE_TAB[p.payload.collection]}`}>View in {meta.label.toLowerCase().includes("board") ? "board" : meta.tab ?? REMOVE_TAB[p.payload.collection]}</a>}
        </div>
      )}
    </div>
  );
}

// Group an answer's sentences into headings, paragraphs and bullet lists.
// Answers saved before sentences carried a layout read as one paragraph.
function toBlocks(sentences) {
  const blocks = [];
  let cur = null;
  for (const s of sentences) {
    if (s.heading) { blocks.push({ type: "h", text: s.heading }); cur = null; }
    const layout = s.layout ?? "continue";
    if (layout === "bullet") {
      if (cur?.type !== "ul") { cur = { type: "ul", items: [] }; blocks.push(cur); }
      cur.items.push([s]);
    } else if (layout === "continue" && cur) {
      if (cur.type === "ul") cur.items[cur.items.length - 1].push(s); else cur.sents.push(s);
    } else {
      cur = { type: "p", sents: [s] };
      blocks.push(cur);
    }
  }
  return blocks;
}

function Sentences({ list, num, law }) {
  const ctx = useCase();
  return list.map((s, i) => (
    <React.Fragment key={i}>
      <span className={`sent ${s.kind}`} title={s.kind === "unsupported" ? "No valid source citation. Do not rely on this sentence." : s.kind === "general_legal" ? "General legal knowledge. Nyaya could not check this against the law library." : undefined}>{s.text}</span>
      {s.kind === "inference" && <span className="kind inference">inference</span>}
      {s.kind === "unsupported" && <span className="kind unsupported">unsupported</span>}
      {s.kind === "general_legal" && <span className="kind unverified" title="General legal knowledge, not checked against the law library. Verify before relying on it.">unverified</span>}
      {s.passageIds.map((id) => (
        <button key={id} className="cite-n" onClick={() => ctx.openPassage(id)} title={ctx.byPassage[id]?.text}>{num(id)}</button>
      ))}
      {(s.lawIds ?? []).map((id) => <LawCite key={id} id={id} info={law?.[id]} />)}
      {s.droppedIds?.length > 0 && <span className="kind unsupported" title="Citations that did not match any passage were removed">{s.droppedIds.length} bad cite removed</span>}
      {s.blockedCitations?.length > 0 && <span className="kind unsupported" title={`Nyaya removed citations it could not verify: ${s.blockedCitations.join("; ")}`}>{s.blockedCitations.length} unverified citation removed</span>}
      {" "}
    </React.Fragment>
  ));
}

function AssistantTurn({ m, onDecided }) {
  const ctx = useCase();
  const [showCites, setShowCites] = useState(false);
  const order = [];
  for (const s of m.sentences ?? []) for (const id of s.passageIds) if (!order.includes(id)) order.push(id);
  const num = (id) => order.indexOf(id) + 1;
  const excerptMode = (m.sentences ?? []).length > 0 && m.sentences.every((s) => s.kind === "excerpt" || (m.mode === "offline" && s.kind === "law"));
  const lawIds = Object.keys(m.law ?? {});

  return (
    <div className="turn-a">
      <div className="turn-a-head">
        <span className="glyph">N</span>
        <span>{excerptMode ? "Most relevant passages in the record" : "Answer from the record"}</span>
        <span>·</span>
        <span>{fmtDate(m.at)}</span>
        <span className="ml-auto"><AiBadge mode={m.mode} model={m.model} /></span>
        {m.cost != null && <span className="faint tiny" title={m.usage ? `${m.usage.input_tokens + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0)} input / ${m.usage.output_tokens} output tokens, at list prices` : "At list prices"}>{fmtUsd(m.cost)}</span>}
      </div>
      {m.stale && <Notice tone="warn" icon={CircleAlert}>Out of date: {m.stale.join(" ")} Ask again for an answer from the current record.</Notice>}
      {m.abstained && <Notice tone="warn" icon={CircleAlert}>Nyaya could not answer this from the record.</Notice>}
      {excerptMode ? (
        <div className="excerpts">
          {m.sentences.map((s, i) => (
            <div key={i} className={`excerpt ${s.kind === "law" ? "law-excerpt" : ""}`}>
              {s.passageIds.map((id) => <Cite key={id} id={id} />)}
              {(s.lawIds ?? []).map((id) => <LawCite key={id} id={id} info={m.law?.[id]} />)}
              <p>{s.text}</p>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="answer-body">
            {toBlocks(m.sentences ?? []).map((b, i) => (
              b.type === "h" ? <h3 key={i} className="answer-h">{b.text}</h3>
                : b.type === "ul" ? <ul key={i}>{b.items.map((item, j) => <li key={j}><Sentences list={item} num={num} law={m.law} /></li>)}</ul>
                  : <p key={i}><Sentences list={b.sents} num={num} law={m.law} /></p>
            ))}
          </div>
          {order.length > 0 && (
            <button className="cites-toggle" aria-expanded={showCites} onClick={() => setShowCites((v) => !v)}>
              <ChevronRight className={showCites ? "open" : ""} />Citations <span className="faint">({order.length} {order.length === 1 ? "passage" : "passages"})</span>
            </button>
          )}
          {order.length > 0 && showCites && (
            <div className="sources-list">
              {order.map((id) => {
                const p = ctx.byPassage[id];
                const s = p && ctx.bySource[p.sourceId];
                return (
                  <button key={id} className="source-ref" onClick={() => ctx.openPassage(id)} title={p?.text}>
                    <span className="n">{num(id)}</span>
                    <div><strong>{shortName(s) || id}</strong><span>{p ? passageLabel(p, s).split(" · ").slice(1).join(" · ") : "unresolved"}</span></div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
      {lawIds.length > 0 && (
        <div className="law-used">
          <div className="eyebrow">Law cited{m.lawState ? ` (${m.lawState === "US" ? "federal" : `${m.lawState} and federal`})` : ""}</div>
          <div className="law-chips">{lawIds.map((id) => <LawCite key={id} id={id} info={m.law[id]} />)}</div>
          <div className="faint tiny">Statute text from Nyaya's law library. This is research for attorney review, not legal advice.</div>
        </div>
      )}
      {m.gaps?.length > 0 && (
        <div className="gaps">
          <div className="eyebrow">Gaps and limits</div>
          <ul>{m.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
        </div>
      )}
      {m.proposals?.length > 0 && <div className="proposals">{m.proposals.map((p) => <ProposalCard key={p.id} m={m} p={p} onDecided={onDecided} />)}</div>}
      {m.alreadyDecidedProposals > 0 && <p className="faint tiny">{m.alreadyDecidedProposals} suggestion{m.alreadyDecidedProposals === 1 ? " was" : "s were"} left out because someone on the case already dismissed, rejected or reviewed {m.alreadyDecidedProposals === 1 ? "it" : "them"}.</p>}
    </div>
  );
}

function Composer({ value, onChange, onSend, busy, ai, big }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className={`composer ${big ? "" : "docked"}`}>
      <textarea ref={ref} rows={big ? 2 : 1} value={value} placeholder={big ? "Ask a question about the record…" : "Ask a follow-up…"} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && value.trim() && !busy) { e.preventDefault(); onSend(value.trim()); } }} />
      <div className="composer-foot">
        <span className="muted small">{ai?.mode === "claude" ? `Claude · ${ai.model}` : "Offline: returns matching passages verbatim"}</span>
        <span className="ml-auto faint tiny">Enter to send · Shift+Enter for a new line</span>
        <button className="btn primary send" disabled={busy || !value.trim()} onClick={() => onSend(value.trim())} aria-label="Send"><ArrowUp /></button>
      </div>
    </div>
  );
}

export default function Ask() {
  const ctx = useCase();
  const caseId = ctx.c.id;
  const [threads, setThreads] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [activeId, setActiveId] = useState(() => localStorage.getItem(threadKey(caseId)) || null);
  const [thread, setThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [pending, setPending] = useState(null);
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState(null);
  const { busy, error, setError, run } = useAction();
  const tracked = useTracked("chat");
  const endRef = useRef(null);
  // Claude may be switched off for questions (NYAYA_CLAUDE_FEATURES).
  const ai = ctx.status?.aiFor?.questions ? ctx.status.ai : { ...ctx.status?.ai, mode: "offline" };

  // The first time a case's chat list loads, reopen the chat this browser was
  // last in, or else the most recent one, so earlier chats never look lost.
  const opened = useRef(null);
  const loadThreads = () => api.get(`/api/cases/${caseId}/threads${showArchived ? "?archived=1" : ""}`).then((list) => {
    setThreads(list);
    if (opened.current === caseId) return;
    opened.current = caseId;
    setActiveId((cur) => (cur && list.some((t) => t.id === cur) ? cur : list[0]?.id ?? null));
  }).catch((e) => setError(e.message));
  useEffect(() => { loadThreads(); }, [caseId, showArchived]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeId) localStorage.setItem(threadKey(caseId), activeId);
    else localStorage.removeItem(threadKey(caseId));
    if (!activeId) { setThread(null); setMessages([]); return; }
    api.get(`/api/threads/${activeId}`).then((d) => { setThread(d.thread); setMessages(d.messages); }).catch(() => setActiveId(null));
  }, [activeId, caseId]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages.length, pending, thread?.id, tracked.job?.draft?.length]);

  const send = (text) => run(async () => {
    setPending(text);
    setDraft("");
    try {
      let t = thread;
      if (!t) {
        t = await api.post(`/api/cases/${caseId}/threads`, {});
      }
      const out = await tracked.post(`/api/threads/${t.id}/messages`, { text });
      if (!thread) { setThread(out.thread); setActiveId(out.thread.id); } else setThread(out.thread);
      setMessages((ms) => [...ms, out.user, out.assistant]);
      loadThreads();
    } catch (e) {
      setDraft(text);
      throw e;
    } finally {
      setPending(null);
    }
  });

  const onDecided = (messageId, p) => {
    setMessages((ms) => ms.map((m) => (m.id === messageId ? { ...m, proposals: m.proposals.map((x) => (x.id === p.id ? p : x)) } : m)));
    loadThreads();
  };

  const patchThread = (body) => run(async () => {
    const t = await api.patch(`/api/threads/${thread.id}`, body);
    setThread(t);
    setRenaming(null);
    if (body.archived) setActiveId(null);
    loadThreads();
  });

  const newChat = () => { setActiveId(null); setDraft(""); setError(null); };
  const empty = !thread && !pending;
  const pendingCount = useMemo(() => messages.reduce((n, m) => n + (m.proposals ?? []).filter((p) => p.status === "pending").length, 0), [messages]);

  return (
    <div className="chat">
      <aside className="chat-side">
        <button className="btn chat-new" onClick={newChat}><MessageSquarePlus />New chat</button>
        <div className="chat-list">
          {threads === null ? <div className="faint small" style={{ padding: 10 }}>Loading…</div>
            : threads.length === 0 ? <div className="faint small" style={{ padding: 10 }}>No chats yet. Each chat keeps its own history, and every answer re-reads the current case record.</div>
              : threads.map((t) => (
                <button key={t.id} className={`chat-item ${t.id === activeId ? "active" : ""} ${t.archived ? "archived" : ""}`} onClick={() => setActiveId(t.id)}>
                  <span className="chat-item-title">{t.title}</span>
                  <span className="chat-item-meta">
                    <span>{t.createdBy}</span><span>·</span><span>{ago(t.updatedAt)}</span>
                    {t.pending > 0 && <span className="chat-pending" title="Proposals waiting for approval">{t.pending}</span>}
                  </span>
                </button>
              ))}
        </div>
        <label className="chat-archived faint tiny"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
      </aside>

      <section className="chat-main">
        {thread && (
          <div className="chat-head">
            {renaming != null ? (
              <form className="chat-rename" onSubmit={(e) => { e.preventDefault(); patchThread({ title: renaming }); }}>
                <input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} />
                <button className="btn sm primary" disabled={busy}>Save</button>
              </form>
            ) : (
              <button className="chat-title" title="Rename" onClick={() => setRenaming(thread.title)}>{thread.title}<Pencil aria-hidden /></button>
            )}
            <span className="faint tiny">Started by {thread.createdBy} · {fmtDate(thread.createdAt)}{pendingCount ? ` · ${pendingCount} proposal${pendingCount > 1 ? "s" : ""} waiting` : ""}</span>
            <button className="btn sm ghost ml-auto" disabled={busy} onClick={() => patchThread({ archived: !thread.archived })}>{thread.archived ? <><ArchiveRestore />Restore</> : <><Archive />Archive</>}</button>
          </div>
        )}

        <div className="chat-scroll">
          {empty ? (
            <div className="ask-wrap">
              <div className="ask-hero">
                <h1>Ask about {ctx.c.title}</h1>
                <p>Answers come only from this case's {ctx.sources.filter((s) => s.status === "processed").length} indexed sources, re-read on every message. Nyaya can propose additions to the timeline, ledger, board and tables; nothing changes until you approve.</p>
              </div>
              <Composer value={draft} onChange={setDraft} onSend={send} busy={busy} ai={ai} big />
              <div className="suggest">
                {(SUGGEST[ctx.c.mode] || []).map((s) => <button key={s} disabled={busy} onClick={() => send(s)}>{s}</button>)}
              </div>
              <div className="legend-row">
                <span><i style={{ background: "var(--surface-3)" }} />Fact, cited</span>
                <span><i style={{ background: "var(--amber-bg)" }} />Inference</span>
                <span><i style={{ background: "var(--bad-bg)" }} />Unsupported, do not rely on</span>
              </div>
              <ErrorNote error={error} />
            </div>
          ) : (
            <div className="chat-thread">
              {messages.map((m) => (m.role === "user"
                ? <div key={m.id} className="turn-q"><div title={`${m.author} · ${fmtDate(m.at)}`}>{m.text}</div></div>
                : <AssistantTurn key={m.id} m={m} onDecided={onDecided} />))}
              {pending && (
                <>
                  <div className="turn-q"><div>{pending}</div></div>
                  <div className="turn-a">
                    <div className="turn-a-head"><span className="glyph">N</span><span className="chat-thinking">Reading the record…</span></div>
                    <Working tracked={tracked} idleLabel="Searching the case record" compact />
                    {tracked.job?.draft?.length > 0 && (
                      <>
                        <ul className="draft-sentences">{tracked.job.draft.map((s, i) => <li key={i}>{s}</li>)}</ul>
                        <div className="faint tiny">Draft. Citations are checked before the answer is shown.</div>
                      </>
                    )}
                  </div>
                </>
              )}
              <div ref={endRef} />
            </div>
          )}
        </div>

        {!empty && (
          <div className="chat-dock">
            <ErrorNote error={error} />
            {thread?.archived ? <Notice tone="info" icon={Archive}>This chat is archived. Restore it to continue.</Notice>
              : <Composer value={draft} onChange={setDraft} onSend={send} busy={busy} ai={ai} />}
          </div>
        )}
      </section>
    </div>
  );
}
