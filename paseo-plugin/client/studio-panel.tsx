import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { overviewRpc, studioUrl } from "../shared/studio";
import { GalleryExport, MediaWorkflow } from "./media";

const MODEL_GROUPS = [
  ["chat", "Chat"],
  ["image", "Image generation"],
  ["edit", "Image editing"],
  ["video", "Video"],
] as const;

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

function makeStyles(colors: Colors, compact: boolean) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.surface0 },
    content: { padding: compact ? 14 : 24, gap: 18 },
    header: { gap: 10 },
    title: { color: colors.foreground, fontSize: compact ? 23 : 26, fontWeight: "700" },
    text: { color: colors.foreground, fontSize: 14 },
    muted: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
    error: { color: colors.statusDanger, fontSize: 13 },
    section: { gap: 12 },
    sectionTitle: { color: colors.foreground, fontSize: 17, fontWeight: "600" },
    groupTitle: { color: colors.foregroundMuted, fontSize: 13, fontWeight: "600" },
    card: {
      gap: 5,
      padding: 12,
      borderWidth: 1,
      borderRadius: 10,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    },
    balances: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    balance: { flexGrow: 1, flexBasis: compact ? "45%" : 130 },
    amount: { color: colors.foreground, fontSize: 20, fontWeight: "600", fontVariant: ["tabular-nums"] },
    columns: { gap: 18, flexDirection: compact ? "column" : "row", alignItems: "stretch" },
    column: { gap: 16, flex: compact ? undefined : 1, minWidth: 0 },
    list: { gap: 8 },
    row: { gap: 4, paddingVertical: 7 },
    buttonRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    button: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      minHeight: 40,
      paddingHorizontal: 12,
      borderRadius: 8,
      backgroundColor: colors.surface2,
      borderWidth: 1,
      borderColor: colors.border,
    },
    buttonLabel: { color: colors.foreground, fontSize: 13, fontWeight: "600" },
    selectedButton: { backgroundColor: colors.accent, borderColor: colors.accent },
    selectedLabel: { color: colors.accentForeground },
    loading: { flexDirection: "row", alignItems: "center", gap: 8 },
  });
}

type Styles = ReturnType<typeof makeStyles>;

function money(value: number) {
  const precision = value !== 0 && Math.abs(value) < 0.01 ? 4 : 2;
  return `$${value.toFixed(precision)}`;
}

function Section({ title, styles, children }: { title: string; styles: Styles; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

export function StudioPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const colors = theme.colors;
  const styles = useMemo(() => makeStyles(colors, layout.compact), [colors, layout.compact]);
  const overview = useRpc(overviewRpc);
  const [openError, setOpenError] = useState(false);
  const [view, setView] = useState<"overview" | "media">("overview");
  const snapshot = useQuery({
    queryKey: ["modal-studio-overview"],
    queryFn: () => overview({}),
    staleTime: 15_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const { data, isFetching, isError, refetch } = snapshot;
  const modelNames = new Map(data?.catalog.map(({ kind, id, name }) => [`${kind}:${id}`, name]));
  async function openStudio() {
    try {
      await Linking.openURL(studioUrl);
      setOpenError(false);
    } catch {
      setOpenError(true);
    }
  }

  function sectionHint(section: "catalog" | "fleet" | "jobs" | "gallery", empty: string) {
    const unavailable = data?.unavailable.includes(section);
    return <Text style={styles.muted}>{unavailable ? "Studio couldn’t load this section. Try refreshing." : empty}</Text>;
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>Modal Studio</Text>
        <View style={styles.buttonRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Opens the Studio running on this device at port 8787"
            onPress={() => void openStudio()}
            style={({ pressed }) => [styles.button, { opacity: pressed ? 0.75 : 1 }]}
          >
            <Icon name="ExternalLink" color={colors.foreground} size={15} />
            <Text style={styles.buttonLabel}>Open Studio on this device</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: isFetching, busy: isFetching }}
            disabled={isFetching}
            onPress={() => void refetch()}
            style={({ pressed }) => [styles.button, { opacity: pressed || isFetching ? 0.65 : 1 }]}
          >
            <Icon name="RefreshCw" color={colors.foreground} size={15} />
            <Text style={styles.buttonLabel}>{isFetching ? "Refreshing…" : "Refresh"}</Text>
          </Pressable>
        </View>
        {openError && <Text accessibilityRole="alert" style={styles.error}>Couldn’t open Studio. Visit {studioUrl} on the device running Studio.</Text>}
        <View style={styles.buttonRow}>
          {([["overview", "Overview"], ["media", "Create media"]] as const).map(([id, title]) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: view === id }}
              onPress={() => setView(id)}
              style={[styles.button, view === id && styles.selectedButton]}
            >
              <Text style={[styles.buttonLabel, view === id && styles.selectedLabel]}>{title}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {isFetching && !data && (
        <View style={styles.loading} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.foregroundMuted} />
          <Text style={styles.muted}>Connecting to Studio on the Paseo host…</Text>
        </View>
      )}
      {isError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {data ? "Refresh failed. Showing the last snapshot." : "Couldn’t reach Modal Studio. Start it on the Paseo host and refresh."}
        </Text>
      )}

      {data && <View style={{ display: view === "media" ? "flex" : "none" }}>
        <MediaWorkflow workspaceId={workspaceId} data={data} theme={theme} layout={layout} />
      </View>}

      {data && view === "overview" && (
        <>
          <Section title="Fleet credits" styles={styles}>
            {data.accounts.length ? (
              <View style={styles.balances}>
                {data.accounts.map((account) => (
                  <View key={account.profile} style={[styles.card, styles.balance]}>
                    <Text style={styles.muted}>{account.profile}</Text>
                    <Text style={styles.amount}>{account.remainingUsd === null ? "Unavailable" : money(account.remainingUsd)}</Text>
                    {account.deployedApps !== null && <Text style={styles.muted}>{account.deployedApps} deployed apps</Text>}
                  </View>
                ))}
              </View>
            ) : sectionHint("fleet", "No Modal accounts listed.")}
          </Section>
          <View style={styles.columns}>
            <View style={styles.column}>
              <Section title="Model catalog" styles={styles}>
                {data.catalog.length ? MODEL_GROUPS.map(([kind, title]) => {
                  const models = data.catalog.filter((model) => model.kind === kind);
                  return (
                    <View key={kind} style={styles.card}>
                      <Text accessibilityRole="header" style={styles.groupTitle}>{title}</Text>
                      {models.length ? models.map((model) => (
                        <View key={model.id} style={styles.row}>
                          <Text style={styles.text}>{model.name}</Text>
                          {model.description ? <Text style={styles.muted}>{model.description}</Text> : null}
                        </View>
                      )) : <Text style={styles.muted}>No models listed.</Text>}
                    </View>
                  );
                }) : sectionHint("catalog", "No models listed.")}
              </Section>
            </View>
            <View style={styles.column}>
              <Section title="Recent jobs" styles={styles}>
                {data.jobs.length ? (
                  <View style={styles.list}>
                    {data.jobs.map((job) => (
                      <View key={job.id} style={styles.card}>
                        <Text style={styles.text}>{modelNames.get(`${job.kind}:${job.engine}`) ?? job.engine}</Text>
                        <Text style={styles.muted}>{[job.status, job.account, job.gpu].filter(Boolean).join(" · ")}</Text>
                        {job.estimatedUsd !== null && <Text style={styles.muted}>Estimated {money(job.estimatedUsd)}</Text>}
                      </View>
                    ))}
                  </View>
                ) : sectionHint("jobs", "No jobs yet.")}
              </Section>
              <Section title="Gallery" styles={styles}>
                {data.gallery.length ? (
                  <View style={styles.list}>
                    {data.gallery.map((item) => (
                      <View key={item.id} style={styles.card}>
                        <Text style={styles.text}>{modelNames.get(`${item.kind}:${item.engine}`) ?? item.engine}</Text>
                        <Text style={styles.muted}>
                          {item.kind}{item.width !== null && item.height !== null ? ` · ${item.width} × ${item.height}` : ""}
                        </Text>
                        <GalleryExport id={item.id} workspaceId={workspaceId} theme={theme} layout={layout} />
                      </View>
                    ))}
                  </View>
                ) : sectionHint("gallery", "No Gallery results yet.")}
              </Section>
            </View>
          </View>
        </>
      )}
    </ScrollView>
  );
}
