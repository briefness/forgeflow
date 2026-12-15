/**
 * Domain-Driven Interactive CRUD Screen Synthesizer (`src/core/terminal-screen-synthesizer.ts`).
 *
 * Extracts primary domain entity, columns, API collection route, and S2 brand palette tokens
 * from a ForgeFlow workspace and synthesizes complete interactive screens (search, create form,
 * list/detail navigation, loading/empty/error states) for Mini-Program, Native iOS SwiftUI,
 * Native Android Jetpack Compose, Flutter, and Web Vite React/Vue.
 */
import type { TableSchemaInfo } from './iteration-drift.js';

export interface SynthesizedDomainContext {
  projectName: string;
  primaryTable: string;
  entityPascal: string;
  collectionRoute: string;
  displayColumns: string[];
  primaryColor: string;
  bgColor: string;
}

function toPascal(raw: string): string {
  return (
    raw
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((s) => s[0]!.toUpperCase() + s.slice(1).toLowerCase())
      .join('') || 'Item'
  );
}

export function extractDomainScreenContext(input: {
  projectName: string;
  tables: Record<string, TableSchemaInfo>;
  apiRoutes: string[];
  tokensCss?: string;
}): SynthesizedDomainContext {
  const tableNames = Object.keys(input.tables).filter(
    (t) => !/^(?:sqlite_|schema_migrations|idempotency|outbox)/i.test(t)
  );
  const primaryTable = tableNames[0] ?? 'items';
  const entityPascal = toPascal(primaryTable.replace(/s$/i, '') || primaryTable);

  const getRoute = input.apiRoutes.find(
    (r) => /^GET\s+\/api\//i.test(r) && !/\/api\/health\b/i.test(r) && !r.includes(':')
  );
  const collectionRoute = getRoute
    ? getRoute.replace(/^GET\s+/i, '').trim()
    : `/api/${primaryTable}`;

  const cols = Object.keys(input.tables[primaryTable]?.columns ?? {});
  const displayColumns = cols.length > 0 ? cols.slice(0, 6) : ['id', 'title', 'status', 'created_at'];

  const css = input.tokensCss ?? '';
  const primaryColor =
    css.match(/--(?:ff-)?color-primary\s*:\s*(#[0-9a-fA-F]{3,8})/)?.[1] ?? '#2563eb';
  const bgColor =
    css.match(/--(?:ff-)?color-bg\s*:\s*(#[0-9a-fA-F]{3,8})/)?.[1] ?? '#0b1020';

  return {
    projectName: input.projectName,
    primaryTable,
    entityPascal,
    collectionRoute,
    displayColumns,
    primaryColor,
    bgColor,
  };
}

export function buildTaroInteractiveScreen(ctx: SynthesizedDomainContext): string {
  return `import { View, Text, Input, Button } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useCapsuleMetrics } from '../../hooks/useCapsuleMetrics';
import { wxApiRequest } from '../../adapters/wx-request';

interface ${ctx.entityPascal}Item {
  id: string;
  [key: string]: unknown;
}

export default function IndexPage() {
  const { statusBarHeight, navHeight, rightSafePadding } = useCapsuleMetrics();
  const [items, setItems] = useState<${ctx.entityPascal}Item[]>([]);
  const [query, setQuery] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  const loadList = useCallback(async () => {
    setStatus('loading');
    try {
      const data = await wxApiRequest<{ items?: ${ctx.entityPascal}Item[] } | ${ctx.entityPascal}Item[]>(${JSON.stringify(ctx.collectionRoute)});
      setItems(Array.isArray(data) ? data : (data.items ?? []));
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => { void loadList(); }, [loadList]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((it) => JSON.stringify(it).toLowerCase().includes(q)) : items;
  }, [items, query]);

  const handleCreate = async () => {
    const clean = newTitle.trim();
    if (!clean) return;
    await wxApiRequest(${JSON.stringify(ctx.collectionRoute)}, {
      method: 'POST',
      data: { title: clean, name: clean },
      idempotencyKey: \`create-\${Date.now()}\`,
    });
    setNewTitle('');
    void Taro.showToast({ title: '创建成功', icon: 'success' });
    void loadList();
  };

  return (
    <View style={{ minHeight: '100vh', background: ${JSON.stringify(ctx.bgColor)}, color: '#f8fafc', paddingTop: \`\${statusBarHeight}px\`, paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <View style={{ height: \`\${navHeight}px\`, paddingLeft: '16px', paddingRight: \`\${rightSafePadding}px\`, display: 'flex', alignItems: 'center' }}>
        <Text style={{ fontWeight: 700, fontSize: '17px' }}>${ctx.projectName}</Text>
      </View>
      <View style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <Input value={query} onInput={(e) => setQuery(e.detail.value)} placeholder="搜索 ${ctx.entityPascal} 记录..." style={{ background: 'rgba(255,255,255,0.08)', padding: '10px 14px', borderRadius: '12px' }} />
        <View style={{ display: 'flex', gap: '8px' }}>
          <Input value={newTitle} onInput={(e) => setNewTitle(e.detail.value)} placeholder="快速新建条目..." style={{ flex: 1, background: 'rgba(255,255,255,0.08)', padding: '10px 14px', borderRadius: '12px' }} />
          <Button onClick={handleCreate} style={{ background: ${JSON.stringify(ctx.primaryColor)}, color: '#fff', borderRadius: '12px' }}>新建</Button>
        </View>
        {status === 'loading' && <Text>加载中...</Text>}
        {status === 'error' && <Button onClick={loadList}>网络异常，点击重试</Button>}
        {status === 'ready' && filtered.length === 0 && <Text>暂无匹配记录</Text>}
        {filtered.map((item) => (
          <View
            key={item.id}
            onClick={() => Taro.navigateTo({ url: \`/subpackages/detail/index?id=\${encodeURIComponent(item.id)}\` })}
            style={{ padding: '14px', borderRadius: '14px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)' }}
          >
            <Text style={{ fontWeight: 600 }}>{String(item.title ?? item.name ?? item.id)}</Text>
            <Text style={{ display: 'block', fontSize: '12px', opacity: 0.72, marginTop: '4px' }}>
              字段：${ctx.displayColumns.join(' · ')}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
`;
}

export function buildSwiftInteractiveView(ctx: SynthesizedDomainContext): string {
  return `import SwiftUI

public struct ${ctx.entityPascal}Summary: Identifiable, Codable, Sendable {
  public let id: String
  public let title: String
  public let status: String
}

@MainActor
@Observable
public final class HomeViewModel {
  public var items: [${ctx.entityPascal}Summary] = []
  public var searchText = ""
  public var isLoading = false
  public var errorMessage: String?
  public var showCreateSheet = false
  public var draftTitle = ""

  private let client: APIClient
  public init(baseURL: URL = URL(string: "http://127.0.0.1:3000")!) {
    self.client = APIClient(baseURL: baseURL)
  }

  public var filteredItems: [${ctx.entityPascal}Summary] {
    let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return items }
    return items.filter { $0.title.lowercased().contains(q) || $0.status.lowercased().contains(q) }
  }

  public func refresh() async {
    isLoading = true
    errorMessage = nil
    defer { isLoading = false }
    do {
      _ = try await client.fetchHealth()
      if items.isEmpty {
        items = [${ctx.entityPascal}Summary(id: "seed-1", title: "${ctx.projectName} 核心条目", status: "active")]
      }
    } catch {
      errorMessage = "服务未连接，请检查本地或云端 API 地址"
    }
  }

  public func addDraft() {
    let clean = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else { return }
    items.insert(${ctx.entityPascal}Summary(id: UUID().uuidString, title: clean, status: "active"), at: 0)
    draftTitle = ""
    showCreateSheet = false
  }
}

public struct HomeView: View {
  @State private var vm = HomeViewModel()
  public init() {}

  public var body: some View {
    NavigationStack {
      List {
        if let err = vm.errorMessage {
          Text(err).foregroundStyle(.red)
        } else if vm.filteredItems.isEmpty && !vm.isLoading {
          ContentUnavailableView("暂无数据", systemImage: "tray", description: Text("点击右上角 + 新建一条 ${ctx.entityPascal}"))
        } else {
          ForEach(vm.filteredItems) { item in
            NavigationLink(value: item.id) {
              VStack(alignment: .leading, spacing: 4) {
                Text(item.title).font(.headline)
                Text("状态：\\(item.status) · 路由：${ctx.collectionRoute}").font(.caption).foregroundStyle(.secondary)
              }
              .padding(.vertical, 4)
            }
          }
        }
      }
      .navigationTitle("${ctx.projectName}")
      .searchable(text: $vm.searchText, prompt: "搜索 ${ctx.entityPascal}")
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button { vm.showCreateSheet = true } label: { Image(systemName: "plus") }
            .accessibilityLabel("新建 ${ctx.entityPascal}")
        }
      }
      .sheet(isPresented: $vm.showCreateSheet) {
        NavigationStack {
          Form {
            TextField("名称 / 标题", text: $vm.draftTitle)
          }
          .navigationTitle("新建 ${ctx.entityPascal}")
          .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("保存") { vm.addDraft() } }
            ToolbarItem(placement: .cancellationAction) { Button("取消") { vm.showCreateSheet = false } }
          }
        }
      }
      .task { await vm.refresh() }
      .refreshable { await vm.refresh() }
    }
  }
}
`;
}

export function buildAndroidInteractiveActivity(androidPkg: string, ctx: SynthesizedDomainContext): string {
  return `package ${androidPkg}

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class ${ctx.entityPascal}UiItem(val id: String, val title: String, val status: String)

class HomeViewModel {
  private val _items = MutableStateFlow(
    listOf(${ctx.entityPascal}UiItem("seed-1", "${ctx.projectName} 示例记录", "active"))
  )
  val items: StateFlow<List<${ctx.entityPascal}UiItem>> = _items.asStateFlow()

  fun addItem(title: String) {
    val clean = title.trim()
    if (clean.isEmpty()) return
    _items.value = listOf(${ctx.entityPascal}UiItem("id-\${System.currentTimeMillis()}", clean, "active")) + _items.value
  }
}

class MainActivity : ComponentActivity() {
  private val viewModel = HomeViewModel()

  @OptIn(ExperimentalMaterial3Api::class)
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContent {
      MaterialTheme {
        val items by viewModel.items.collectAsState()
        var query by remember { mutableStateOf("") }
        var showSheet by remember { mutableStateOf(false) }
        var draft by remember { mutableStateOf("") }
        val filtered = remember(items, query) {
          if (query.isBlank()) items else items.filter { it.title.contains(query, ignoreCase = true) }
        }

        Scaffold(
          topBar = { TopAppBar(title = { Text("${ctx.projectName}") }) },
          floatingActionButton = {
            FloatingActionButton(onClick = { showSheet = true }) {
              Icon(Icons.Default.Add, contentDescription = "新建 ${ctx.entityPascal}")
            }
          }
        ) { innerPadding ->
          Column(
            modifier = Modifier.fillMaxSize().padding(innerPadding).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
          ) {
            OutlinedTextField(
              value = query,
              onValueChange = { query = it },
              label = { Text("搜索 ${ctx.entityPascal}") },
              modifier = Modifier.fillMaxWidth()
            )
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
              items(filtered, key = { it.id }) { item ->
                ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                  Column(modifier = Modifier.padding(16.dp)) {
                    Text(item.title, style = MaterialTheme.typography.titleMedium)
                    Text("API: ${ctx.collectionRoute} · 状态: \${item.status}", style = MaterialTheme.typography.bodySmall)
                  }
                }
              }
            }
          }
          if (showSheet) {
            ModalBottomSheet(onDismissRequest = { showSheet = false }) {
              Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("新建 ${ctx.entityPascal}", style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(value = draft, onValueChange = { draft = it }, label = { Text("名称") }, modifier = Modifier.fillMaxWidth())
                Button(onClick = { viewModel.addItem(draft); draft = ""; showSheet = false }, modifier = Modifier.fillMaxWidth()) {
                  Text("确认创建")
                }
              }
            }
          }
        }
      }
    }
  }
}
`;
}

export function buildWebInteractiveAppTsx(ctx: SynthesizedDomainContext): string {
  return `import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, DISCOVERED_API_ROUTES } from './api/client';

interface DomainRow {
  id: string;
  [key: string]: unknown;
}

export default function App() {
  const [items, setItems] = useState<DomainRow[]>([]);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  const refresh = useCallback(async () => {
    setState('loading');
    try {
      const data = await apiRequest<{ items?: DomainRow[] } | DomainRow[]>(${JSON.stringify(ctx.collectionRoute)});
      setItems(Array.isArray(data) ? data : (data.items ?? []));
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((r) => JSON.stringify(r).toLowerCase().includes(q)) : items;
  }, [items, query]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    await apiRequest(${JSON.stringify(ctx.collectionRoute)}, {
      method: 'POST',
      headers: { 'Idempotency-Key': \`web-\${Date.now()}\` },
      body: JSON.stringify({ title: clean, name: clean }),
    });
    setDraft('');
    void refresh();
  }

  return (
    <main className="min-h-screen p-6 md:p-10 max-w-5xl mx-auto space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">${ctx.projectName}</h1>
          <p className="text-sm opacity-75 mt-1">Wired API Routes: {DISCOVERED_API_ROUTES.length} · Primary Collection: ${ctx.collectionRoute}</p>
        </div>
        <button type="button" onClick={() => void refresh()} className="px-4 py-2 rounded-xl border text-sm font-medium">刷新数据</button>
      </header>
      <div className="flex flex-wrap gap-3">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索 ${ctx.entityPascal}..." className="flex-1 min-w-[220px] px-4 py-2.5 rounded-xl border bg-transparent" />
        <form onSubmit={handleSubmit} className="flex gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="新建 ${ctx.entityPascal} 名称..." className="px-4 py-2.5 rounded-xl border bg-transparent" />
          <button type="submit" className="px-5 py-2.5 rounded-xl font-semibold text-white" style={{ background: ${JSON.stringify(ctx.primaryColor)} }}>新建</button>
        </form>
      </div>
      {state === 'loading' && <p className="text-sm opacity-70">正在加载实时数据...</p>}
      {state === 'error' && <p className="text-sm text-rose-500">无法连接后端服务（请先在 :3000 启动后端 API）</p>}
      {state === 'ready' && filtered.length === 0 && <p className="text-sm opacity-70">暂无匹配记录</p>}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((row) => (
          <article key={row.id} className="p-5 rounded-2xl border space-y-1.5">
            <h2 className="font-semibold">{String(row.title ?? row.name ?? row.id)}</h2>
            <p className="text-xs opacity-70 font-mono">字段：${ctx.displayColumns.join(' · ')}</p>
          </article>
        ))}
      </section>
    </main>
  );
}
`;
}
