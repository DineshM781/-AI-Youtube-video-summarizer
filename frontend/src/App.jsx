import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Sun, Moon, ArrowUp, FileText, Download, Play, AlertCircle, Sparkles, Menu, Plus, MessageSquare, ExternalLink } from 'lucide-react';
import html2pdf from 'html2pdf.js';
import './App.css';

const STEPS = [
  { id: "fetch", label: "Fetching transcript from API" },
  { id: "translate", label: "Translating content" },
  { id: "summarize", label: "Generating smart summary" },
  { id: "output", label: "Preparing final output" },
];

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [sessions, setSessions] = useState(() => {
    const saved = localStorage.getItem('chatSessions');
    return saved ? JSON.parse(saved) : [{ id: Date.now(), title: 'New Session', messages: [] }];
  });
  const [activeId, setActiveId] = useState(() => {
    const saved = localStorage.getItem('activeSessionId');
    return saved ? JSON.parse(saved) : sessions[0]?.id || Date.now();
  });
  
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [inputVal, setInputVal] = useState("");
  const [language, setLanguage] = useState("en");

  const [isProcessing, setIsProcessing] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [doneSteps, setDoneSteps] = useState([]);
  
  const messagesEndRef = useRef(null);

  // Sync to localStorage
  useEffect(() => {
    localStorage.setItem('chatSessions', JSON.stringify(sessions));
    localStorage.setItem('activeSessionId', JSON.stringify(activeId));
  }, [sessions, activeId]);

  useEffect(() => {
    if (theme === 'light') document.body.classList.add('light');
    else document.body.classList.remove('light');
    localStorage.setItem('theme', theme);
  }, [theme]);

  const activeSession = sessions.find(s => s.id === activeId) || sessions[0];
  const messages = activeSession?.messages || [];
  const isChatMode = !!activeSession?.url;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, doneSteps, activeStep, activeId]);

  const createNewChat = () => {
    const newId = Date.now();
    setSessions(prev => [{ id: newId, title: 'New Session', messages: [] }, ...prev]);
    setActiveId(newId);
    if (window.innerWidth < 768) setIsSidebarOpen(false);
  };

  const advanceSteps = (outputLang) => {
    const sequence = outputLang === "ta"
      ? ["fetch", "translate", "summarize", "output"]
      : ["fetch", "translate", "summarize"];
    let i = 0;
    const tick = () => {
      if (i < sequence.length) {
        setActiveStep(i);
        i++;
        setTimeout(tick, i === 1 ? 1200 : i === 2 ? 3000 : 2500);
      }
    };
    tick();
  };

  const handleSend = async () => {
    const val = inputVal.trim();
    if (!val) return;

    const userMsg = { id: Date.now(), role: 'user', content: val };
    
    // Determine if it's the first message (meaning it's a URL)
    let newTitle = activeSession.title;
    if (!isChatMode) {
      newTitle = "Video: " + (val.split('v=')[1]?.substring(0,8) || "Summary");
    }

    setSessions(prev => prev.map(s => 
      s.id === activeId 
        ? { ...s, title: newTitle, url: s.url || val, messages: [...s.messages, userMsg] }
        : s
    ));
    
    setInputVal("");
    setIsProcessing(true);
    setActiveStep(0);
    setDoneSteps([]);

    const aiMsgId = Date.now() + 1;
    setSessions(prev => prev.map(s => 
      s.id === activeId 
        ? { ...s, messages: [...s.messages, { id: aiMsgId, role: 'ai', status: 'loading', type: isChatMode ? 'chat' : 'summary' }] }
        : s
    ));
    
    if (!isChatMode) advanceSteps(language);

    try {
      const endpoint = isChatMode ? "http://localhost:5000/chat-video" : "http://localhost:5000/summarize";
      const payload = isChatMode 
        ? { url: activeSession?.url || val, messages: [...messages, userMsg], language }
        : { url: val, language };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      
      if (!res.ok) throw new Error(data.error || "An error occurred.");

      setSessions(prev => prev.map(s => {
        if (s.id !== activeId) return s;
        const newMsgs = s.messages.map(msg => 
          msg.id === aiMsgId 
            ? { 
                ...msg, 
                status: 'done', 
                content: isChatMode ? data.answer : data.summary, 
                sources: data.sources || [],
                langUsed: data.language_used, 
                srcLang: data.transcript_source 
              }
            : msg
        );
        return { ...s, messages: newMsgs };
      }));
      if (!isChatMode) setDoneSteps(STEPS.map(s => s.id));

    } catch (err) {
      setSessions(prev => prev.map(s => {
        if (s.id !== activeId) return s;
        const newMsgs = s.messages.map(msg => 
          msg.id === aiMsgId 
            ? { ...msg, status: 'error', errorMsg: err.message || "Failed to process request." }
            : msg
        );
        return { ...s, messages: newMsgs };
      }));
    }
    
    setIsProcessing(false);
    setActiveStep(-1);
  };

  const downloadPDF = (summaryText) => {
    const printElement = document.createElement("div");
    printElement.className = "pdf-export-container";
    printElement.innerText = "Video Summary\n\n" + summaryText;
    html2pdf().set({ margin: 1, filename: "Video_Summary.pdf", image: { type: "jpeg", quality: 0.98 }, html2canvas: { scale: 2 }, jsPDF: { unit: "in", format: "letter", orientation: "portrait" } }).from(printElement).save();
  };

  const renderAiMessage = (msg) => {
    if (msg.status === 'loading') {
      if (msg.type === 'summary') {
        return (
          <div className="progress-inline">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: 'var(--text1)', fontWeight: 600 }}>
              <Sparkles size={18} fill="currentColor" className="spin" style={{ animationDuration: '2s' }} /> Processing Video...
            </div>
            {STEPS.map((step, i) => {
              const isDone = doneSteps.includes(step.id);
              const isActive = activeStep === i && !isDone;
              return (
                <motion.div key={step.id} className={`step-item ${isDone ? "done" : ""} ${isActive ? "active" : ""}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                  <div className="step-icon">{isDone ? "✓" : isActive ? <span className="spin" style={{ width: 12, height: 12 }} /> : "○"}</div>
                  {step.label}
                </motion.div>
              );
            })}
          </div>
        );
      } else {
        return (
          <div style={{ padding: '0 8px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text2)', fontStyle: 'italic' }}>
            <span className="spin" style={{ width: 14, height: 14 }} /> AI is thinking...
          </div>
        );
      }
    }
    
    if (msg.status === 'error') {
      return (
        <div className="error-card" style={{ marginTop: 0 }}>
          <div className="error-title"><AlertCircle size={18} /> Error Processing Request</div>
          <div className="error-body">{msg.errorMsg}</div>
        </div>
      );
    }

    const isSummary = msg.type === 'summary';

    return (
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
        {isSummary && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
            {msg.langUsed && <span className="badge badge-blue">{msg.langUsed} Summary</span>}
            {msg.srcLang && <span className="badge badge-gray" title="Original Language">📝 {msg.srcLang}</span>}
          </div>
        )}
        
        <div className="ai-content">{msg.content}</div>
        
        {msg.sources && msg.sources.length > 0 && (
          <div className="citation-block" style={{ marginTop: '16px', padding: '12px', background: 'var(--surface2)', borderRadius: '12px', border: '1px solid var(--border2)' }}>
            <h4 style={{ fontSize: '0.85rem', color: 'var(--text2)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <ExternalLink size={14} /> Web Sources Used
            </h4>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {msg.sources.map((src, idx) => (
                <li key={idx}>
                  <a href={src} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', textDecoration: 'none', fontSize: '0.85rem', wordBreak: 'break-all' }}>
                    {src}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="msg-actions">
          {isSummary && (
            <button className="action-btn" onClick={() => downloadPDF(msg.content)}>
              <Download size={14} /> Download PDF
            </button>
          )}
        </div>

        {isSummary && (
          <div style={{ marginTop: '20px', padding: '12px 16px', background: 'rgba(10,132,255,0.08)', border: '1px solid rgba(10,132,255,0.2)', borderRadius: '12px', color: 'var(--accent)', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sparkles size={16} fill="currentColor" /> Want to know more? You can now chat directly about this video below!
          </div>
        )}
      </motion.div>
    );
  };

  return (
    <div className="app-wrapper">
      <div className="bg-mesh" aria-hidden="true">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
        <div className="blob blob-3"></div>
      </div>

      <aside className={`sidebar ${!isSidebarOpen ? 'closed' : ''}`}>
        <div className="sidebar-header">
          <button className="new-chat-btn" onClick={createNewChat}>
            <Plus size={18} /> New Session
          </button>
        </div>
        <div className="history-list">
          {sessions.map(s => (
            <button key={s.id} className={`history-item ${s.id === activeId ? 'active' : ''}`} onClick={() => { setActiveId(s.id); if (window.innerWidth < 768) setIsSidebarOpen(false); }}>
              <MessageSquare size={16} /> <span>{s.title}</span>
            </button>
          ))}
        </div>
      </aside>

      <main className="main-content">
        <nav className="top-nav">
          <div className="nav-left">
            <button className="menu-btn" onClick={() => setIsSidebarOpen(!isSidebarOpen)}>
              <Menu size={20} />
            </button>
            <div className="nav-brand">
              <div className="nav-icon"><Play size={16} fill="currentColor" /></div>
              <span className="nav-title">Video Analyst</span>
            </div>
          </div>
          <button className="theme-toggle-btn" onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} aria-label="Toggle theme">
            <AnimatePresence mode="wait">
              <motion.div key={theme} initial={{ rotate: -90, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 90, opacity: 0 }} transition={{ duration: 0.2 }}>
                {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
              </motion.div>
            </AnimatePresence>
          </button>
        </nav>

        <div className="chat-feed" onClick={() => { if (window.innerWidth < 768 && isSidebarOpen) setIsSidebarOpen(false); }}>
          <div className="chat-feed-inner">
            {messages.length === 0 ? (
              <motion.div className="empty-state" initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}>
                <div className="empty-icon"><FileText size={28} /></div>
                <div className="empty-title">Ready for a new video</div>
                <div className="empty-subtitle">Paste a YouTube link below to summarize it, then we can chat about it!</div>
              </motion.div>
            ) : (
              <AnimatePresence initial={false}>
                {messages.map(msg => (
                  <motion.div key={msg.id} className={`message-row ${msg.role}`} initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", bounce: 0.3 }}>
                    <div className="message-bubble">
                      {msg.role === 'user' ? <div>{msg.content}</div> : renderAiMessage(msg)}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            )}
            <div ref={messagesEndRef} style={{ height: 1 }} />
          </div>
        </div>

        <div className="input-dock-wrapper">
          <div className="input-dock">
            <div className="input-box">
              <input
                type="text"
                className="chat-input"
                placeholder={isChatMode ? "Ask a question about the video..." : "Paste a YouTube URL to summarize..."}
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !isProcessing) handleSend(); }}
              />

              {!isChatMode && (
                <div className="lang-select">
                  <button className={`lang-btn ${language === 'en' ? 'active' : ''}`} onClick={() => setLanguage('en')} disabled={isProcessing}> EN </button>
                  <button className={`lang-btn ${language === 'ta' ? 'active' : ''}`} onClick={() => setLanguage('ta')} disabled={isProcessing}> TA </button>
                </div>
              )}

              <button className={`send-btn ${inputVal.trim() && !isProcessing ? 'submit-active' : ''}`} onClick={handleSend} disabled={!inputVal.trim() || isProcessing}>
                {isProcessing ? <span className="spin" style={{ width: 16, height: 16, borderTopColor: 'transparent', borderColor: 'currentColor' }} /> : <ArrowUp size={20} strokeWidth={2.5} />}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default App;
