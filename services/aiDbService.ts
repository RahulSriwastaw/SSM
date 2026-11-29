import { supabase } from './supabase';

/**
 * IndexedDB + Supabase Cloud Sync Service for User-Owned Gemini Integration
 * Local browser IndexedDB acts as an instant offline cache, while authenticated users
 * also sync Design Studio docs and AI conversations to Supabase.
 */

export interface AiSettings {
  id: 'current_settings';
  authType: 'oauth' | 'apikey' | 'none';
  apiKey?: string;
  accessToken?: string;
  tokenExpiresAt?: number;
  userEmail?: string;
  userName?: string;
  preferredLanguage: 'Hindi' | 'English' | 'Hinglish';
  updatedAt: number;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  actionType?: 'explain' | 'why_wrong' | 'concept' | 'teach' | 'followup';
  timestamp: number;
}

export interface AiConversation {
  questionId: string;
  questionText: string;
  options: { label: string; text: string }[];
  userAnswer?: string;
  correctAnswer?: string;
  topic?: string;
  messages: AiMessage[];
  createdAt: number;
  updatedAt: number;
}

const DB_NAME = 'user_gemini_educational_db';
const DB_VERSION = 3;

const STORES = {
  SETTINGS: 'ai_settings',
  CONVERSATIONS: 'ai_conversations',
  EXTRACTED_PAGES: 'extracted_pages',
  MOCKTEST_SETS: 'mocktest_sets',
  DESIGN_DOCS: 'design_docs'
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      return reject(new Error('IndexedDB is not supported in this environment'));
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORES.CONVERSATIONS)) {
        const convStore = db.createObjectStore(STORES.CONVERSATIONS, { keyPath: 'questionId' });
        convStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        convStore.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.EXTRACTED_PAGES)) {
        const pageStore = db.createObjectStore(STORES.EXTRACTED_PAGES, { keyPath: 'id' });
        pageStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.MOCKTEST_SETS)) {
        const mockStore = db.createObjectStore(STORES.MOCKTEST_SETS, { keyPath: 'id' });
        mockStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.DESIGN_DOCS)) {
        db.createObjectStore(STORES.DESIGN_DOCS, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ----------------- AI SETTINGS -----------------

/**
 * Personal API keys / Google OAuth are switched off: usage runs on the user's plan.
 * Credentials are never returned or stored, and any key saved earlier is wiped.
 */
function withoutCredentials(settings: AiSettings): AiSettings {
  const { apiKey, accessToken, tokenExpiresAt, ...rest } = settings;
  return { ...rest, authType: 'none' };
}

export async function getAiSettings(): Promise<AiSettings> {
  const stored = await readAiSettings();
  if (stored.apiKey || stored.accessToken) saveAiSettings({}).catch(() => {}); // wipe the old key from this browser
  return withoutCredentials(stored);
}

async function readAiSettings(): Promise<AiSettings> {
  try {
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORES.SETTINGS, 'readonly');
      const store = tx.objectStore(STORES.SETTINGS);
      const req = store.get('current_settings');

      req.onsuccess = () => {
        if (req.result) {
          resolve(req.result);
        } else {
          // Default initial settings
          resolve({
            id: 'current_settings',
            authType: 'none',
            preferredLanguage: 'Hindi',
            updatedAt: Date.now()
          });
        }
      };

      req.onerror = () => {
        resolve({
          id: 'current_settings',
          authType: 'none',
          preferredLanguage: 'Hindi',
          updatedAt: Date.now()
        });
      };
    });
  } catch (err) {
    console.error('[aiDbService] Failed to get settings:', err);
    return {
      id: 'current_settings',
      authType: 'none',
      preferredLanguage: 'Hindi',
      updatedAt: Date.now()
    };
  }
}

export async function saveAiSettings(settings: Partial<AiSettings>): Promise<AiSettings> {
  const current = await readAiSettings();
  const updated: AiSettings = withoutCredentials({
    ...current,
    ...settings,
    id: 'current_settings',
    updatedAt: Date.now()
  });

  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.SETTINGS, 'readwrite');
    const store = tx.objectStore(STORES.SETTINGS);
    const req = store.put(updated);
    req.onsuccess = () => resolve(updated);
    req.onerror = () => reject(req.error);
  });
}

export async function clearAiCredentials(): Promise<void> {
  const current = await getAiSettings();
  await saveAiSettings({
    ...current,
    authType: 'none',
    apiKey: undefined,
    accessToken: undefined,
    tokenExpiresAt: undefined,
    userEmail: undefined,
    userName: undefined
  });
}

// ----------------- AI CONVERSATIONS -----------------

function isCloudUser(userId?: string): userId is string {
  return !!(supabase && userId && userId !== 'guest');
}

function cloudConvId(userId: string, questionId: string): string {
  return `${userId}__${questionId}`;
}

function syncConversationToSupabase(conv: AiConversation, userId?: string): void {
  if (!isCloudUser(userId)) return;
  Promise.resolve(
    supabase!
      .from('user_ai_conversations')
      .upsert(
        {
          id: cloudConvId(userId, conv.questionId),
          user_id: userId,
          question_id: conv.questionId,
          question_text: conv.questionText || '',
          options: conv.options || [],
          user_answer: conv.userAnswer || null,
          correct_answer: conv.correctAnswer || null,
          topic: conv.topic || null,
          messages: conv.messages || [],
          created_at: conv.createdAt || Date.now(),
          updated_at: conv.updatedAt || Date.now(),
        },
        { onConflict: 'id' }
      )
  ).catch((err) => console.warn('[Supabase Sync] user_ai_conversations upsert notice:', err?.message || err));
}

export async function getConversation(questionId: string, userId?: string): Promise<AiConversation | null> {
  const db = await openDb();
  const local = await new Promise<AiConversation | null>((resolve, reject) => {
    const tx = db.transaction(STORES.CONVERSATIONS, 'readonly');
    const store = tx.objectStore(STORES.CONVERSATIONS);
    const req = store.get(questionId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });

  if (!isCloudUser(userId)) return local;

  try {
    const { data, error } = await supabase!
      .from('user_ai_conversations')
      .select('*')
      .eq('id', cloudConvId(userId, questionId))
      .maybeSingle();

    if (error || !data) return local;

    const cloud: AiConversation = {
      questionId: data.question_id,
      questionText: data.question_text || '',
      options: data.options || [],
      userAnswer: data.user_answer || undefined,
      correctAnswer: data.correct_answer || undefined,
      topic: data.topic || undefined,
      messages: data.messages || [],
      createdAt: Number(data.created_at) || Date.now(),
      updatedAt: Number(data.updated_at) || Date.now(),
    };

    if (!local || cloud.updatedAt >= local.updatedAt) {
      await saveConversation(cloud);
      return cloud;
    }
    syncConversationToSupabase(local, userId);
    return local;
  } catch {
    return local;
  }
}

export async function saveConversation(conversation: AiConversation, userId?: string): Promise<void> {
  const db = await openDb();
  const record: AiConversation = {
    ...conversation,
    updatedAt: conversation.updatedAt || Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORES.CONVERSATIONS, 'readwrite');
    const store = tx.objectStore(STORES.CONVERSATIONS);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
  syncConversationToSupabase(record, userId);
}

export async function appendMessageToConversation(
  questionId: string,
  questionData: {
    questionText: string;
    options: { label: string; text: string }[];
    userAnswer?: string;
    correctAnswer?: string;
    topic?: string;
  },
  newMessage: Omit<AiMessage, 'id' | 'timestamp'>,
  userId?: string
): Promise<AiConversation> {
  let conv = await getConversation(questionId, userId);

  const fullMessage: AiMessage = {
    ...newMessage,
    id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: Date.now()
  };

  if (!conv) {
    conv = {
      questionId,
      questionText: questionData.questionText,
      options: questionData.options,
      userAnswer: questionData.userAnswer,
      correctAnswer: questionData.correctAnswer,
      topic: questionData.topic,
      messages: [fullMessage],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  } else {
    conv.messages.push(fullMessage);
    conv.userAnswer = questionData.userAnswer || conv.userAnswer;
    conv.correctAnswer = questionData.correctAnswer || conv.correctAnswer;
    conv.updatedAt = Date.now();
  }

  await saveConversation(conv, userId);
  return conv;
}

export async function getAllConversations(userId?: string): Promise<AiConversation[]> {
  const db = await openDb();
  const local = await new Promise<AiConversation[]>((resolve, reject) => {
    const tx = db.transaction(STORES.CONVERSATIONS, 'readonly');
    const store = tx.objectStore(STORES.CONVERSATIONS);
    const req = store.getAll();
    req.onsuccess = () => {
      const results: AiConversation[] = req.result || [];
      results.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(results);
    };
    req.onerror = () => reject(req.error);
  });

  if (!isCloudUser(userId)) return local;

  try {
    const { data, error } = await supabase!
      .from('user_ai_conversations')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(100);

    if (error || !data) return local;

    const cloud: AiConversation[] = data.map((r: any) => ({
      questionId: r.question_id,
      questionText: r.question_text || '',
      options: r.options || [],
      userAnswer: r.user_answer || undefined,
      correctAnswer: r.correct_answer || undefined,
      topic: r.topic || undefined,
      messages: r.messages || [],
      createdAt: Number(r.created_at) || Date.now(),
      updatedAt: Number(r.updated_at) || Date.now(),
    }));

    const byId = new Map<string, AiConversation>();
    for (const c of cloud) byId.set(c.questionId, c);
    for (const l of local) {
      const existing = byId.get(l.questionId);
      if (!existing || l.updatedAt > existing.updatedAt) {
        byId.set(l.questionId, l);
        syncConversationToSupabase(l, userId);
      }
    }

    const merged = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    for (const c of cloud) {
      const localMatch = local.find(l => l.questionId === c.questionId);
      if (!localMatch || c.updatedAt > localMatch.updatedAt) {
        saveConversation(c).catch(() => {});
      }
    }
    return merged;
  } catch {
    return local;
  }
}

export async function deleteConversation(questionId: string, userId?: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORES.CONVERSATIONS, 'readwrite');
    const store = tx.objectStore(STORES.CONVERSATIONS);
    const req = store.delete(questionId);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });

  if (isCloudUser(userId)) {
    Promise.resolve(
      supabase!
        .from('user_ai_conversations')
        .delete()
        .eq('id', cloudConvId(userId, questionId))
    ).catch(() => {});
  }
}

export async function clearAllAiHistory(userId?: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORES.CONVERSATIONS, 'readwrite');
    const store = tx.objectStore(STORES.CONVERSATIONS);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });

  if (isCloudUser(userId)) {
    Promise.resolve(
      supabase!
        .from('user_ai_conversations')
        .delete()
        .eq('user_id', userId)
    ).catch(() => {});
  }
}

export async function exportHistoryAsJson(): Promise<string> {
  const history = await getAllConversations();
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    totalQuestions: history.length,
    conversations: history
  }, null, 2);
}

// ----------------- LOCAL EXTRACTED DOCUMENTS -----------------

export interface SavedExtractedDoc {
  id: string;
  fileName: string;
  pageCount: number;
  extractedText: string;
  elements: any[];
  timestamp: number;
}

export async function saveExtractedDocument(doc: SavedExtractedDoc): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.EXTRACTED_PAGES, 'readwrite');
    const store = tx.objectStore(STORES.EXTRACTED_PAGES);
    const req = store.put(doc);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getAllExtractedDocuments(): Promise<SavedExtractedDoc[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.EXTRACTED_PAGES, 'readonly');
    const store = tx.objectStore(STORES.EXTRACTED_PAGES);
    const req = store.getAll();
    req.onsuccess = () => {
      const docs: SavedExtractedDoc[] = req.result || [];
      docs.sort((a, b) => b.timestamp - a.timestamp);
      resolve(docs);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteExtractedDocument(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.EXTRACTED_PAGES, 'readwrite');
    const store = tx.objectStore(STORES.EXTRACTED_PAGES);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ----------------- DESIGN STUDIO DOCUMENTS (local cache + Supabase cloud sync) -----------------

/** Stored Design Studio document; the full shape is DesignDoc in services/designDoc.ts. */
type StoredDesign = { id: string; title: string; updatedAt: number; layout?: string };

function designStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const req = run(db.transaction(STORES.DESIGN_DOCS, mode).objectStore(STORES.DESIGN_DOCS));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  }));
}

function syncDesignToSupabase<T extends StoredDesign>(doc: T, userId?: string): void {
  if (!isCloudUser(userId)) return;
  Promise.resolve(
    supabase!
      .from('user_designs')
      .upsert(
        {
          id: doc.id,
          user_id: userId,
          title: doc.title || 'Untitled Design',
          layout: doc.layout || 'document',
          doc,
          updated_at: doc.updatedAt || Date.now(),
        },
        { onConflict: 'id' }
      )
  ).catch((err) => console.warn('[Supabase Sync] user_designs upsert notice:', err?.message || err));
}

export const saveDesignDoc = async <T extends StoredDesign>(doc: T, userId?: string) => {
  await designStore<unknown>('readwrite', s => s.put(doc));
  syncDesignToSupabase(doc, userId);
};

export const getDesignDocs = async <T extends StoredDesign>(userId?: string): Promise<T[]> => {
  const local = await designStore<T[]>('readonly', s => s.getAll())
    .then(docs => (docs || []).sort((a, b) => b.updatedAt - a.updatedAt));

  if (!isCloudUser(userId)) return local;

  try {
    const { data, error } = await supabase!
      .from('user_designs')
      .select('doc, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(50);

    if (error || !data) return local;

    const cloud = data.map((r: any) => r.doc as T).filter(Boolean);
    const byId = new Map<string, T>();
    for (const c of cloud) byId.set(c.id, c);
    for (const l of local) {
      const existing = byId.get(l.id);
      if (!existing || l.updatedAt > existing.updatedAt) {
        byId.set(l.id, l);
        syncDesignToSupabase(l, userId);
      }
    }

    for (const c of cloud) {
      const localMatch = local.find(l => l.id === c.id);
      if (!localMatch || c.updatedAt > localMatch.updatedAt) {
        designStore<unknown>('readwrite', s => s.put(c)).catch(() => {});
      }
    }

    return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return local;
  }
};

export const deleteDesignDoc = async (id: string, userId?: string) => {
  await designStore<unknown>('readwrite', s => s.delete(id));
  if (isCloudUser(userId)) {
    Promise.resolve(
      supabase!
        .from('user_designs')
        .delete()
        .eq('id', id)
        .eq('user_id', userId)
    ).catch(() => {});
  }
};

// ----------------- LOCAL MOCKTEST SETS (WITH FULL PAGES & IMAGES) -----------------

export async function saveMocktestSetToDb(item: any): Promise<void> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.MOCKTEST_SETS, 'readwrite');
      const store = tx.objectStore(STORES.MOCKTEST_SETS);
      const req = store.put(item);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('[aiDbService] Failed to save mocktest to IndexedDB:', err);
  }
}

export async function getMocktestSetFromDb(id: string): Promise<any | null> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.MOCKTEST_SETS, 'readonly');
      const store = tx.objectStore(STORES.MOCKTEST_SETS);
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

export async function getAllMocktestSetsFromDb(): Promise<any[]> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.MOCKTEST_SETS, 'readonly');
      const store = tx.objectStore(STORES.MOCKTEST_SETS);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = req.result || [];
        items.sort((a: any, b: any) => (b.timestamp || 0) - (a.timestamp || 0));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return [];
  }
}

export async function deleteMocktestSetFromDb(id: string): Promise<void> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.MOCKTEST_SETS, 'readwrite');
      const store = tx.objectStore(STORES.MOCKTEST_SETS);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (_) {}
}


