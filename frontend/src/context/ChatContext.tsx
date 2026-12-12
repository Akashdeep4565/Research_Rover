import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from 'react'
import type {
  ChatMessage,
  Conversation,
  ConversationSummary,
  ConversationMessage,
  DocumentItem,
  PDFUploadResponse,
} from '@/types'
import {
  chatApi,
  conversationsApi,
  filesApi,
  embeddingsApi,
  type ChatRequest,
  type ChatHistoryMessage,
  type FileInfo,
} from '@/services/api'
import { useEmbedding } from '@/context/EmbeddingContext'

const SESSION_STORAGE_KEY = 'research_rover_active_convo_id'

// Feature flag: set to true to re-enable inbound PDF upload & PDF document selection in AI Chat
export const ENABLE_PDF_UPLOAD = false

// ── Helper functions for corpus CSV filtering and sorting (matching AnalyticsPage) ──
function isCorpusCsv(filename: string): boolean {
  const lower = filename.toLowerCase()
  if (!lower.endsWith('.csv')) return false
  if (lower.includes('_analysis_')) return false
  if (lower.endsWith('_keyword_frequency.csv') || lower.endsWith('_keyword_presence_matrix.csv')) return false
  if (lower.startsWith('temp_')) return false
  return true
}

function getFileTimestamp(file: FileInfo): number {
  if (typeof file.created_at === 'number') {
    return file.created_at
  }
  if (typeof file.created_at === 'string') {
    const num = Number(file.created_at)
    if (!isNaN(num) && num > 0) return num
    const parsed = new Date(file.created_at).getTime()
    return isNaN(parsed) ? 0 : parsed
  }
  return 0
}

const getStoredConvoId = (): string | null => {
  try {
    return sessionStorage.getItem(SESSION_STORAGE_KEY)
  } catch {
    return null
  }
}

const setStoredConvoId = (id: string | null) => {
  try {
    if (id) {
      sessionStorage.setItem(SESSION_STORAGE_KEY, id)
    } else {
      sessionStorage.removeItem(SESSION_STORAGE_KEY)
    }
  } catch {
    // Ignore storage availability errors
  }
}

const initialMessage: ChatMessage = {
  id: '1',
  type: 'assistant',
  content:
    "Hello! I'm your AI research assistant. I can help you analyze and understand research papers, summarize methodologies, extract insights, and explain complex concepts.\n\nSelect a collection to ground my answers in your indexed papers, or ask any research question directly.",
  timestamp: Date.now() - 60000,
}

const getInitialDatasetMessage = (
  filename: string,
  displayName?: string,
  isPdf?: boolean
): ChatMessage => ({
  id: `init-${filename}`,
  type: 'assistant',
  content: isPdf
    ? `Hello! I'm ready to answer questions about the document **${displayName || filename}**.\n\nAsk about methodologies, key findings, conclusions, or specific sections in this paper. All answers include document-grounded page-level citations.`
    : `Hello! I'm ready to answer questions about **${displayName || filename}**.\n\nAsk about methodologies, findings, datasets, limitations, or comparisons between papers in this collection.`,
  timestamp: Date.now(),
})

const mapConversationMessageToChatMessage = (m: ConversationMessage): ChatMessage => ({
  id: m.id,
  type: m.role as 'user' | 'assistant',
  content: m.content,
  timestamp: new Date(m.created_at).getTime(),
  isError: m.is_error,
  sources: m.sources || [],
  conversation_id: m.conversation_id,
})

const mapErrorToUserFriendly = (rawError: any): string => {
  const errStr = String(rawError || '').toLowerCase()
  if (
    errStr.includes('429') ||
    errStr.includes('resource_exhausted') ||
    errStr.includes('quota') ||
    errStr.includes('rate limit')
  ) {
    return 'The AI model rate limit was reached. Please wait a moment and try again.'
  }
  if (
    errStr.includes('503') ||
    errStr.includes('unavailable') ||
    errStr.includes('overloaded')
  ) {
    return 'The AI service is temporarily overloaded or unavailable. Please retry in a few moments.'
  }
  if (errStr.includes('dataset mismatch')) {
    return rawError
  }
  if (errStr.includes('timeout') || errStr.includes('120000ms')) {
    return 'The request timed out while analyzing your papers. Please try asking a more specific question, or retry.'
  }
  if (errStr.includes('network error') || errStr.includes('econnrefused') || errStr.includes('failed to fetch')) {
    return 'Unable to connect to the Research Rover backend service. Please ensure the backend is running.'
  }
  return rawError || 'Failed to generate response'
}

interface ChatContextValue {
  messages: ChatMessage[]
  inputMessage: string
  setInputMessage: (v: string) => void
  selectedFile: string | null
  setSelectedFile: (f: string | null) => void
  availableFiles: string[]
  /** Add a filename to the dropdown (if missing) and select it. */
  addAvailableFile: (filename: string) => void
  isLoading: boolean
  streamingStatus: string | null
  error: string
  setError: (e: string) => void
  hasEmbeddings: boolean
  sendMessage: (customText?: string) => Promise<void>
  stopGeneration: () => void
  regenerateResponse: () => Promise<void>
  clearConversation: () => void

  // ─── Phase 4 Document & PDF Management ─────────────────────────────────────
  availableDocuments: DocumentItem[]
  selectedDocument: DocumentItem | null
  isUploadingPdf: boolean
  uploadError: string | null
  uploadPdfDocument: (file: File) => Promise<PDFUploadResponse | null>
  refreshDocuments: () => Promise<void>
  refreshFiles: () => Promise<void>

  // ─── Phase 3B Persistent Conversation Management ───────────────────────────
  activeConversationId: string | null
  conversations: ConversationSummary[]
  isLoadingConversations: boolean
  isLoadingMessages: boolean
  conversationError: string | null
  loadConversations: (dataset?: string | null) => Promise<void>
  createConversation: (title?: string, dataset?: string | null) => Promise<Conversation | null>
  createNewConversation: (title?: string, dataset?: string | null) => Promise<Conversation | null>
  openConversation: (id: string) => Promise<void>
  selectConversation: (id: string) => Promise<void>
  renameConversation: (id: string, title: string) => Promise<void>
  deleteConversation: (id: string) => Promise<void>
  refreshConversations: () => Promise<void>
}

const ChatContext = createContext<ChatContextValue | undefined>(undefined)

/**
 * Holds persistent chat + embedding state above the router so the selected file,
 * active conversation session, and in-flight embedding jobs all survive page navigation
 * and browser refreshes.
 *
 * Messages and conversations are persistently stored and backed by the FastAPI + SQLite
 * backend layer.
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  const { isCreating, completedFile } = useEmbedding()
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [activeConversationId, setActiveConversationId] = useState<string | null>(() => getStoredConvoId())
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([initialMessage])
  const [isLoadingConversations, setIsLoadingConversations] = useState(false)
  const [isLoadingMessages, setIsLoadingMessages] = useState(false)
  const [conversationError, setConversationError] = useState<string | null>(null)

  const [inputMessage, setInputMessage] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null)
  const [availableFiles, setAvailableFiles] = useState<string[]>([])
  const [availableDocuments, setAvailableDocuments] = useState<DocumentItem[]>([])
  const [isUploadingPdf, setIsUploadingPdf] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [hasEmbeddings, setHasEmbeddings] = useState(false)

  const abortControllerRef = useRef<AbortController | null>(null)
  const activeConvoIdRef = useRef<string | null>(activeConversationId)
  activeConvoIdRef.current = activeConversationId
  const lastRefreshedMissingFileRef = useRef<string | null>(null)

  const selectedDocument = availableDocuments.find((d) => d.id === selectedFile) || null

  const refreshFiles = useCallback(async () => {
    try {
      const files: FileInfo[] = await filesApi.list()
      const csvFiles = files.filter((f) => isCorpusCsv(f.filename))
      csvFiles.sort((a, b) => getFileTimestamp(b) - getFileTimestamp(a))

      const csvDocs: DocumentItem[] = csvFiles.map((f) => ({
        id: f.filename,
        type: 'csv',
        display_name: f.filename,
        file_size: f.size || 0,
        created_at: getFileTimestamp(f),
        has_embeddings: false,
        status: 'ready',
      }))

      let visibleDocs: DocumentItem[] = csvDocs
      if (ENABLE_PDF_UPLOAD) {
        try {
          const allDocs = await filesApi.listDocuments()
          const pdfDocs = allDocs.filter((d) => d.type === 'pdf')
          visibleDocs = [...pdfDocs, ...csvDocs]
        } catch {
          visibleDocs = csvDocs
        }
      }

      setAvailableDocuments(visibleDocs)
      setAvailableFiles(visibleDocs.map((d) => d.id))
    } catch (err) {
      console.error('Error loading corpus files:', err)
    }
  }, [])

  const refreshDocuments = refreshFiles

  // Load available corpus CSVs (and PDFs when enabled) once on mount
  useEffect(() => {
    refreshFiles()
  }, [refreshFiles])

  // Poll status for any PDF documents currently in 'indexing' state
  useEffect(() => {
    if (!ENABLE_PDF_UPLOAD) return
    const indexingDocs = availableDocuments.filter((d) => d.type === 'pdf' && d.status === 'indexing')
    if (indexingDocs.length === 0) return

    let isMounted = true
    const intervalId = setInterval(async () => {
      try {
        const updates = await Promise.all(
          indexingDocs.map(async (doc) => {
            try {
              const status = await filesApi.getPdfStatus(doc.id)
              return { docId: doc.id, status }
            } catch (err) {
              console.warn(`Failed to poll status for ${doc.id}:`, err)
              return null
            }
          })
        )

        if (!isMounted) return

        let hasChanges = false
        setAvailableDocuments((prev) => {
          const next = prev.map((doc) => {
            const update = updates.find((u) => u && u.docId === doc.id)
            if (update && update.status && update.status.status !== doc.status) {
              hasChanges = true
              return {
                ...doc,
                status: update.status.status,
                has_embeddings: update.status.status === 'ready',
                total_pages: update.status.total_pages ?? doc.total_pages,
              }
            }
            return doc
          })
          return hasChanges ? next : prev
        })
      } catch (pollErr) {
        console.warn('PDF status polling error:', pollErr)
      }
    }, 3000)

    return () => {
      isMounted = false
      clearInterval(intervalId)
    }
  }, [availableDocuments])

  // When an embedding job finishes, refresh file list and auto-select it
  useEffect(() => {
    if (!completedFile) return
    setAvailableFiles((prev) =>
      prev.includes(completedFile) ? prev : [completedFile, ...prev]
    )
    setAvailableDocuments((prev) => {
      if (prev.some((d) => d.id === completedFile)) return prev
      const newDoc: DocumentItem = {
        id: completedFile,
        type: 'csv',
        display_name: completedFile,
        file_size: 0,
        created_at: Date.now(),
        has_embeddings: true,
        status: 'ready',
      }
      return [newDoc, ...prev]
    })
    setSelectedFile(completedFile)
    refreshFiles()
  }, [completedFile, refreshFiles])

  // Refresh file list if selectedFile is a CSV not yet present in availableFiles
  useEffect(() => {
    if (
      selectedFile &&
      selectedFile.toLowerCase().endsWith('.csv') &&
      !availableFiles.includes(selectedFile) &&
      lastRefreshedMissingFileRef.current !== selectedFile
    ) {
      lastRefreshedMissingFileRef.current = selectedFile
      refreshFiles()
    }
  }, [selectedFile, availableFiles, refreshFiles])

  // Refresh embedding status when selectedFile changes
  useEffect(() => {
    if (!selectedFile) {
      setHasEmbeddings(false)
      return
    }
    const currentDoc = availableDocuments.find((d) => d.id === selectedFile)
    if (currentDoc && currentDoc.type === 'pdf') {
      setHasEmbeddings(currentDoc.status === 'ready' && currentDoc.has_embeddings)
      return
    }
    let cancelled = false
    embeddingsApi
      .getStatus(selectedFile)
      .then((status) => {
        if (!cancelled) setHasEmbeddings(status.embeddings_exist)
      })
      .catch(() => {
        if (!cancelled) setHasEmbeddings(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedFile, completedFile, availableDocuments])

  // ─── Persistent Conversation Actions ────────────────────────────────────────

  const currentFilterRef = useRef<string | null | undefined>(undefined)

  const loadConversations = useCallback(async (datasetFilter?: string | null) => {
    setIsLoadingConversations(true)
    currentFilterRef.current = datasetFilter
    try {
      let allItems: ConversationSummary[] = []
      let offset = 0
      const limit = 50
      let total = 0

      // Page through all results if total > limit to ensure complete list retrieval
      do {
        const res = await conversationsApi.list(datasetFilter ?? undefined, limit, offset)
        allItems = [...allItems, ...(res.conversations || [])]
        total = res.total || 0
        offset += limit
      } while (allItems.length < total && offset < total)

      setConversations(allItems)
      setConversationError(null)
    } catch (err: any) {
      console.error('Failed to load conversations:', err)
      setConversationError(err?.error || err?.message || 'Failed to load conversations')
    } finally {
      setIsLoadingConversations(false)
    }
  }, [])

  const refreshConversations = useCallback(async () => {
    await loadConversations(currentFilterRef.current)
  }, [loadConversations])

  const openConversation = useCallback(async (conversationId: string) => {
    if (!conversationId) return

    // Abort any in-flight generation
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    setIsLoading(false)
    setStreamingStatus(null)
    setError('')

    // Immediately update active ID and indicate loading
    setActiveConversationId(conversationId)
    setStoredConvoId(conversationId)
    setIsLoadingMessages(true)
    setConversationError(null)

    try {
      const convo = await conversationsApi.get(conversationId)

      // Guard against race conditions if another conversation was opened while awaiting
      if (activeConvoIdRef.current !== conversationId) return

      // Synchronize dataset association
      if (convo.dataset_filename) {
        const ds = convo.dataset_filename
        setSelectedFile(ds)
        setAvailableFiles((prev) =>
          prev.includes(ds) ? prev : [ds, ...prev]
        )
        if (isCorpusCsv(ds)) {
          setAvailableDocuments((prev) => {
            if (prev.some((d) => d.id === ds)) return prev
            return [
              {
                id: ds,
                type: 'csv',
                display_name: ds,
                file_size: 0,
                created_at: Date.now(),
                has_embeddings: false,
                status: 'ready',
              },
              ...prev,
            ]
          })
        }
      } else {
        setSelectedFile(null)
      }

      if (convo.messages && convo.messages.length > 0) {
        setMessages(convo.messages.map(mapConversationMessageToChatMessage))
      } else {
        const convoDoc = convo.dataset_filename
          ? availableDocuments.find((d) => d.id === convo.dataset_filename)
          : null
        setMessages([
          convo.dataset_filename
            ? getInitialDatasetMessage(
                convo.dataset_filename,
                convoDoc?.display_name,
                convoDoc?.type === 'pdf'
              )
            : initialMessage,
        ])
      }
    } catch (err: any) {
      console.error(`Failed to load conversation ${conversationId}:`, err)
      setConversationError(err?.error || err?.message || 'Failed to load conversation')
      // Reset fallback message state
      const fallbackDoc = selectedFile
        ? availableDocuments.find((d) => d.id === selectedFile)
        : null
      setMessages([
        selectedFile
          ? getInitialDatasetMessage(
              selectedFile,
              fallbackDoc?.display_name,
              fallbackDoc?.type === 'pdf'
            )
          : initialMessage,
      ])
      throw err
    } finally {
      setIsLoadingMessages(false)
    }
  }, [selectedFile, availableDocuments])

  const createConversation = useCallback(async (
    title?: string,
    dataset?: string | null
  ): Promise<Conversation | null> => {
    setIsLoadingConversations(true)
    try {
      const targetDataset = dataset !== undefined ? dataset : selectedFile
      const newConvo = await conversationsApi.create({
        title: title || 'New Conversation',
        dataset_filename: targetDataset || null,
      })

      setActiveConversationId(newConvo.id)
      setStoredConvoId(newConvo.id)

      const convoDoc = newConvo.dataset_filename
        ? availableDocuments.find((d) => d.id === newConvo.dataset_filename)
        : null
      setMessages([
        newConvo.dataset_filename
          ? getInitialDatasetMessage(
              newConvo.dataset_filename,
              convoDoc?.display_name,
              convoDoc?.type === 'pdf'
            )
          : initialMessage,
      ])
      setConversationError(null)

      // Refresh list in background
      refreshConversations()
      return newConvo
    } catch (err: any) {
      console.error('Failed to create conversation:', err)
      setConversationError(err?.error || err?.message || 'Failed to create conversation')
      return null
    } finally {
      setIsLoadingConversations(false)
    }
  }, [selectedFile, refreshConversations])

  const renameConversation = useCallback(async (conversationId: string, newTitle: string) => {
    if (!conversationId || !newTitle.trim()) return
    try {
      const updated = await conversationsApi.rename(conversationId, newTitle.trim())
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId ? { ...c, title: updated.title, updated_at: updated.updated_at } : c
        )
      )
    } catch (err: any) {
      console.error(`Failed to rename conversation ${conversationId}:`, err)
      setConversationError(err?.error || err?.message || 'Failed to rename conversation')
      throw err
    }
  }, [])

  const deleteConversation = useCallback(async (conversationId: string) => {
    if (!conversationId) return
    try {
      await conversationsApi.delete(conversationId)
      setConversations((prev) => prev.filter((c) => c.id !== conversationId))

      // If the active conversation was deleted, clear active state and show welcome message
      if (activeConversationId === conversationId) {
        setActiveConversationId(null)
        setStoredConvoId(null)
        setMessages([
          selectedFile ? getInitialDatasetMessage(selectedFile) : initialMessage,
        ])
      }
    } catch (err: any) {
      console.error(`Failed to delete conversation ${conversationId}:`, err)
      setConversationError(err?.error || err?.message || 'Failed to delete conversation')
      throw err
    }
  }, [activeConversationId, selectedFile])

  // Restore conversation after browser refresh on startup
  useEffect(() => {
    loadConversations(undefined).then(() => {
      const storedId = getStoredConvoId()
      if (storedId) {
        openConversation(storedId).catch(() => {
          setStoredConvoId(null)
          setActiveConversationId(null)
        })
      }
    })
  }, [loadConversations, openConversation])

  // Dataset / Document switching handler ensuring conversation isolation
  const handleSetSelectedFile = (file: string | null) => {
    if (file === selectedFile) return
    setSelectedFile(file)

    // Unbind active conversation if bound to a different dataset to avoid cross-dataset contamination
    setActiveConversationId(null)
    setStoredConvoId(null)
    const targetDoc = file ? availableDocuments.find((d) => d.id === file) : null
    setMessages([
      file
        ? getInitialDatasetMessage(
            file,
            targetDoc?.display_name,
            targetDoc?.type === 'pdf'
          )
        : initialMessage,
    ])
    setError('')
    setConversationError(null)
  }

  const addAvailableFile = (filename: string) => {
    setAvailableFiles((prev) =>
      prev.includes(filename) ? prev : [filename, ...prev]
    )
    if (isCorpusCsv(filename)) {
      setAvailableDocuments((prev) => {
        if (prev.some((d) => d.id === filename)) return prev
        return [
          {
            id: filename,
            type: 'csv',
            display_name: filename,
            file_size: 0,
            created_at: Date.now(),
            has_embeddings: false,
            status: 'ready',
          },
          ...prev,
        ]
      })
    }
    handleSetSelectedFile(filename)
  }

  const uploadPdfDocument = useCallback(async (file: File): Promise<PDFUploadResponse | null> => {
    setIsUploadingPdf(true)
    setUploadError(null)
    try {
      const res = await filesApi.uploadPdf(file)
      // Optimistically register in document list
      const newDocItem: DocumentItem = {
        id: res.doc_id,
        display_name: res.title || res.filename,
        type: 'pdf',
        has_embeddings: false,
        status: res.status || 'indexing',
        file_size: res.file_size,
        total_pages: null,
        created_at: Date.now() / 1000,
      }
      setAvailableDocuments((prev) => [newDocItem, ...prev.filter((d) => d.id !== res.doc_id)])
      setAvailableFiles((prev) => [res.doc_id, ...prev.filter((f) => f !== res.doc_id)])
      // Auto-select uploaded PDF
      handleSetSelectedFile(res.doc_id)
      refreshDocuments().catch(() => {})
      return res
    } catch (err: any) {
      const errMsg =
        err?.response?.data?.detail ||
        err?.response?.data?.error ||
        err?.message ||
        'Failed to upload PDF document.'
      setUploadError(errMsg)
      console.error('PDF upload error:', err)
      return null
    } finally {
      setIsUploadingPdf(false)
    }
  }, [refreshDocuments, availableDocuments])

  const stopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    setStreamingStatus(null)
    setIsLoading(false)
  }

  const sendMessage = async (customText?: string) => {
    const textToSend = (customText ?? inputMessage).trim()
    if (!textToSend || isCreating || isLoading) return

    // Guard against queries to PDF documents that are not yet ready
    const activeDoc = availableDocuments.find((d) => d.id === selectedFile)
    if (activeDoc && activeDoc.type === 'pdf') {
      if (activeDoc.status === 'indexing') {
        setError(
          `The document "${activeDoc.display_name}" is currently indexing. Please wait until indexing completes before sending questions.`
        )
        return
      }
      if (activeDoc.status === 'failed') {
        setError(
          `The document "${activeDoc.display_name}" failed indexing and cannot be queried. Please choose another document or re-upload.`
        )
        return
      }
    }

    // Abort any existing in-flight request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller

    let currentConvoId = activeConversationId

    // Auto-create persistent conversation if not yet initialized
    if (!currentConvoId) {
      try {
        const created = await conversationsApi.create({
          title: 'New Conversation',
          dataset_filename: selectedFile || null,
        })
        currentConvoId = created.id
        setActiveConversationId(created.id)
        setStoredConvoId(created.id)
      } catch (createErr) {
        console.warn('Failed to auto-create conversation session, continuing with stateless fallback:', createErr)
      }
    }

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      type: 'user',
      content: textToSend,
      timestamp: Date.now(),
      conversation_id: currentConvoId || undefined,
    }

    const assistantTempId = `asst-${Date.now()}`
    const assistantMessage: ChatMessage = {
      id: assistantTempId,
      type: 'assistant',
      content: '',
      timestamp: Date.now(),
      sources: [],
      conversation_id: currentConvoId || undefined,
      isStreaming: true,
    }

    // Optimistically update message list with user query and streaming placeholder
    setMessages((prev) => [
      ...prev.filter((m) => !m.id.startsWith('init-') && m.id !== '1'),
      userMessage,
      assistantMessage,
    ])

    if (!customText) {
      setInputMessage('')
    }
    setIsLoading(true)
    setStreamingStatus('Searching paper embeddings...')
    setError('')

    // Collect recent 6 turns for conversational context
    const currentHistory = messages.filter(
      (m) =>
        (m.type === 'user' || m.type === 'assistant') &&
        !m.id.startsWith('init-') &&
        m.id !== '1'
    )
    const historyPayload: ChatHistoryMessage[] = currentHistory
      .slice(-6)
      .map((m) => ({
        role: m.type as 'user' | 'assistant',
        content: m.content,
      }))

    let accumulatedText = ''

    try {
      const chatRequest: ChatRequest = {
        message: textToSend,
        filename: selectedFile || undefined,
        history: historyPayload,
        conversation_id: currentConvoId || undefined,
      }

      await chatApi.streamMessage(chatRequest, {
        signal: controller.signal,
        onStatus: (statusPayload) => {
          if (currentConvoId && activeConvoIdRef.current !== currentConvoId) return
          if (statusPayload?.message) {
            setStreamingStatus(statusPayload.message)
          }
        },
        onCitations: (sources) => {
          if (currentConvoId && activeConvoIdRef.current !== currentConvoId) return
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantTempId ? { ...m, sources } : m))
          )
        },
        onDelta: (token) => {
          if (currentConvoId && activeConvoIdRef.current !== currentConvoId) return
          accumulatedText += token
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId
                ? { ...m, content: accumulatedText }
                : m
            )
          )
        },
        onDone: (donePayload) => {
          if (currentConvoId && activeConvoIdRef.current !== currentConvoId) return
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId
                ? {
                    ...m,
                    id: donePayload.message_id || m.id,
                    conversation_id: donePayload.conversation_id || m.conversation_id,
                    isStreaming: false,
                  }
                : m
            )
          )
          refreshConversations()
        },
        onError: (errorPayload) => {
          if (currentConvoId && activeConvoIdRef.current !== currentConvoId) return
          const userFriendly = mapErrorToUserFriendly(errorPayload?.error)
          setError(userFriendly)
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantTempId
                ? {
                    ...m,
                    content: accumulatedText.trim()
                      ? `${accumulatedText.trim()}\n\n**Generation error:** ${userFriendly}`
                      : `**Generation error:** ${userFriendly}`,
                    isError: true,
                    isStreaming: false,
                  }
                : m
            )
          )
        },
      })
    } catch (err: any) {
      if (currentConvoId && activeConvoIdRef.current !== currentConvoId) {
        return
      }

      if (controller.signal.aborted || err?.name === 'AbortError' || err?.message === 'canceled') {
        const stoppedText = accumulatedText.trim()
          ? `${accumulatedText.trim()}\n\n*[Generation stopped by user]*`
          : '*[Generation stopped by user]*'

        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTempId
              ? {
                  ...m,
                  content: stoppedText,
                  isStreaming: false,
                }
              : m
          )
        )
        return
      }

      const userFriendlyError = mapErrorToUserFriendly(err?.message || err?.error || err?.detail)
      setError(userFriendlyError)

      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantTempId
            ? {
                ...m,
                content: accumulatedText.trim()
                  ? `${accumulatedText.trim()}\n\n**Generation error:** ${userFriendlyError}`
                  : `**Generation error:** ${userFriendlyError}`,
                isError: true,
                isStreaming: false,
              }
            : m
        )
      )
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      setStreamingStatus(null)
      setIsLoading(false)
    }
  }

  const regenerateResponse = async () => {
    if (isLoading || isCreating) return

    const lastUserMsg = [...messages].reverse().find((m) => m.type === 'user')
    if (!lastUserMsg) return

    const userMsgIndex = messages.lastIndexOf(lastUserMsg)
    if (userMsgIndex >= 0) {
      setMessages(messages.slice(0, userMsgIndex))
    }

    await sendMessage(lastUserMsg.content)
  }

  const clearConversation = () => {
    stopGeneration()
    setActiveConversationId(null)
    setStoredConvoId(null)
    const currentDoc = selectedFile
      ? availableDocuments.find((d) => d.id === selectedFile)
      : null
    setMessages([
      selectedFile
        ? getInitialDatasetMessage(
            selectedFile,
            currentDoc?.display_name,
            currentDoc?.type === 'pdf'
          )
        : initialMessage,
    ])
    setError('')
    setConversationError(null)
  }

  const value: ChatContextValue = {
    messages,
    inputMessage,
    setInputMessage,
    selectedFile,
    setSelectedFile: handleSetSelectedFile,
    availableFiles,
    addAvailableFile,
    availableDocuments,
    selectedDocument,
    isUploadingPdf,
    uploadError,
    uploadPdfDocument,
    refreshDocuments,
    refreshFiles,
    isLoading,
    streamingStatus,
    error,
    setError,
    hasEmbeddings,
    sendMessage,
    stopGeneration,
    regenerateResponse,
    clearConversation,

    // Phase 3B/3C Persistent Conversation Management
    activeConversationId,
    conversations,
    isLoadingConversations,
    isLoadingMessages,
    conversationError,
    loadConversations,
    createConversation,
    createNewConversation: createConversation,
    openConversation,
    selectConversation: openConversation,
    renameConversation,
    deleteConversation,
    refreshConversations,
  }

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
}

export function useChat() {
  const ctx = useContext(ChatContext)
  if (!ctx) throw new Error('useChat must be used within a ChatProvider')
  return ctx
}
