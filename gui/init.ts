import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  compactSegments,
  providerForModel,
  reportGroups,
  type ReportAccount,
  type ReportWindow,
  type Segment,
  type Tone,
} from "./format.ts"
import { fromWire, type Snapshot, type WireSnapshot } from "./snapshot.ts"

// Same id as QuotaRpc in src/rpc.ts, which can't be imported: Desktop loads only this folder.
const RPC_ID = "cpa-quota"
const FALLBACK_INTERVAL_MS = 5 * 60 * 1000
const DIALOG = "report"

const COLORS: Record<Tone, SemanticToken> = {
  provider: "text-base",
  label: "text-weak",
  ok: "status-success",
  warn: "status-warning",
  critical: "status-danger",
  empty: "status-danger",
  stale: "text-weaker",
}

const barTone = (tone: Tone) => (tone === "ok" ? "success" : tone === "warn" ? "warning" : "danger")

const providerIcon = (id: string, size: number): UiNode | undefined => {
  if (id === "claude") return ui.icon("claude", { size, color: ui.hex("#D97757") })
  if (id === "codex") return ui.icon("codex", { size, color: "text-base" })
}

interface Status {
  label: string
  color: SemanticToken
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Composer = ctx.GetService("Composer")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const I18n = ctx.GetService("I18n")

  const changed = ctx.CreateSignal()
  let server = Servers.Current()
  let snapshot: Snapshot | undefined
  let unavailable = false
  let refreshing = false

  function apply(wire: WireSnapshot) {
    snapshot = fromWire(wire)
    unavailable = false
    changed.Fire()
  }

  async function refresh(force = false) {
    if (force && refreshing) return
    const target = server
    if (force) {
      refreshing = true
      changed.Fire()
    }
    const res = await Server.RpcAsync<{ output?: WireSnapshot }>(RPC_ID, "get", force ? { force: true } : {})
    if (force) refreshing = false
    // The window moved to another server while this was in flight.
    if (target !== server) return changed.Fire()
    const wire = res.ok ? res.json?.output : undefined
    if (wire) apply(wire)
    else {
      unavailable = true
      changed.Fire()
    }
    if (force && (!wire || wire.failed || wire.rejected)) Toast.Error(I18n.T("refresh.failed"), wire?.rejected)
  }

  Server.OnEvent<WireSnapshot>(`rpc.${RPC_ID}.changed`).Connect((event) => apply(event.data))
  Server.Connected.Connect((up) => {
    if (up) void refresh()
  })
  Servers.Changed.Connect(() => {
    const current = Servers.Current()
    if (current === server) return
    server = current
    snapshot = undefined
    unavailable = false
    changed.Fire()
    void refresh()
  })
  setInterval(() => void refresh(), FALLBACK_INTERVAL_MS)
  void refresh()

  function status(): Status | undefined {
    if (snapshot && !snapshot.configured) return { label: I18n.T("status.unconfigured"), color: "status-warning" }
    if (snapshot?.rejected) {
      return { label: I18n.T("status.rejected", { reason: snapshot.rejected }), color: "status-danger" }
    }
    if (!snapshot?.accounts?.length && (snapshot?.failed || unavailable)) {
      return { label: I18n.T("status.unavailable"), color: "text-weak" }
    }
    if (!snapshot?.accounts) return { label: I18n.T("status.loading"), color: "text-weak" }
  }

  function open() {
    Dialog.Open(DIALOG)
    void refresh(true)
  }

  function segmentNode(segment: Segment, index: number): UiNode {
    const icon = segment.provider && providerIcon(segment.provider, 14)
    if (icon) return ui.row({ align: "center", pl: index ? 10 : 0, pr: 6 }, [icon])
    return ui.text(segment.text, {
      size: 12,
      color: COLORS[segment.tone],
      weight: segment.tone === "label" || segment.tone === "stale" ? "regular" : "semibold",
      tabular: true,
      noWrap: true,
    })
  }

  ctx.AddSlot({
    id: "strip",
    at: "window.bottom",
    render: (view) => {
      const model = Composer.Model()
      const version = `${changed.Version()}:${model?.providerId}:${model?.modelId}:${I18n.Locale().id}`
      return view.Memo("strip", version, () => {
        const state = status()
        const metas = snapshot?.providers ?? []
        const active = model ? providerForModel(metas, model.modelId, model.providerId) : undefined
        const segments = state ? [] : compactSegments(metas, snapshot?.accounts ?? [], active)
        if (!state && !segments.length) return null
        const summary = state?.label ?? segments.map((s) => s.text).join("")
        return ui.frame(
          {
            key: "strip",
            direction: "row",
            w: "full",
            h: 26,
            px: 14,
            align: "center",
            clip: true,
            border: "border-weak",
            borderSides: [1, 0, 0, 0],
            hover: "surface-hover",
            focusable: true,
            role: "button",
            label: I18n.T("strip.label", { summary }),
            onPress: view.Handler(open),
          },
          state ? [ui.text(state.label, { size: 12, color: state.color, truncate: true })] : segments.map(segmentNode),
        )
      })
    },
  })

  function windowRow(w: ReportWindow): UiNode {
    const meta = [w.detail, w.reset && I18n.T("row.reset", { time: w.reset })].filter(Boolean).join("  ")
    return ui.row({ w: "full", align: "center", gap: 10 }, [
      ui.text(w.label, { w: 72, size: 13, color: "text-weak", truncate: true }),
      ui.progressBar({
        w: 88,
        height: 4,
        value: Math.max(0, Math.min(100, w.remainingPct)),
        tone: barTone(w.tone),
        label: I18n.T("row.remaining", { window: w.label }),
      }),
      ui.text(w.pct, { w: 42, size: 13, color: COLORS[w.tone], weight: "semibold", tabular: true, textAlign: "end" }),
      ui.text(meta, { grow: 1, shrink: true, size: 12, color: "text-weak", tabular: true, truncate: true }),
    ])
  }

  function accountNode(provider: string, account: ReportAccount): UiNode {
    const name = snapshot?.providers?.find((p) => p.id === provider)?.name ?? provider
    return ui.row({ w: "full", align: "start", gap: 10 }, [
      ui.box({ w: 20, role: "img", label: name, help: name }, [providerIcon(provider, 20) ?? ui.icon("status", { size: 20 })]),
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 6 }, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.text(account.account, { size: 14, weight: "semibold", color: "text-strong", shrink: true, truncate: true }),
          account.plan && ui.text(`· ${account.plan}`, { size: 13, color: "text-weak", shrink: true, truncate: true }),
        ]),
        account.error && ui.text(I18n.T("row.error", { reason: account.error }), { color: "status-danger", wrap: true }),
        !account.error && !account.windows.length && ui.text(I18n.T("row.empty"), { color: "text-weak" }),
        ...account.windows.map(windowRow),
        account.stale && ui.text(account.stale, { size: 12, color: "text-weaker" }),
      ].map((node) => node || null)),
    ])
  }

  function report(): UiNode[] {
    const state = status()
    if (state) return [ui.text(state.label, { color: state.color, wrap: true })]
    const accounts = reportGroups(snapshot?.providers ?? [], snapshot?.accounts ?? []).flatMap((group) =>
      group.accounts.map((account) => accountNode(group.provider, account)),
    )
    if (!accounts.length) return [ui.text(I18n.T("status.empty"), { color: "text-weak" })]
    return accounts.flatMap((node, i) => (i ? [ui.divider(), node] : [node]))
  }

  ctx.AddDialog({
    id: DIALOG,
    title: I18n.T("title"),
    render: (view) =>
      view.Memo("report", `${changed.Version()}:${I18n.Locale().id}`, () =>
        ui.col({ w: "full" }, [
          ui.dialogHeader({ title: I18n.T("title"), wrapTitle: false }),
          ui.col({ w: "full", px: 16, pb: 16, gap: 14 }, report()),
          ui.row({ w: "full", px: 16, pb: 16, justify: "end" }, [
            ui.button({
              key: "refresh",
              text: I18n.T("refresh"),
              variant: "neutral",
              loading: refreshing,
              onPress: view.Handler(() => void refresh(true)),
            }),
          ]),
        ]),
      ),
  })

  ctx.AddCommand({
    id: "refresh",
    title: I18n.T("refresh.command"),
    slash: { name: "quota" },
    run: open,
  })
})
