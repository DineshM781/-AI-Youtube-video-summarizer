from flask import Flask, request, jsonify, send_from_directory
from youtube_transcript_api import YouTubeTranscriptApi
from youtube_transcript_api._errors import NoTranscriptFound, TranscriptsDisabled
from flask_cors import CORS
import requests
import logging
import traceback
import re
from duckduckgo_search import DDGS
import json

# Set up logging to a file to avoid Windows console encoding issues
logging.basicConfig(
    filename='server.log',
    level=logging.INFO,
    format='%(asctime)s %(levelname)s: %(message)s',
    encoding='utf-8'
)

app = Flask(__name__, static_folder='.')
CORS(app)

@app.route('/')
def index():
    return send_from_directory('.', 'index.html')

# Ollama Configuration
OLLAMA_API_URL = "http://localhost:11434/api/generate"
OLLAMA_CHAT_URL = "http://localhost:11434/api/chat"
MODEL_NAME = "mistral"


LANG_NAMES = {
    "en": "English",
    "ta": "Tamil"
}

# Languages to try for transcript, in order of preference
TRANSCRIPT_LANG_PRIORITY = ["en", "ta", "en-US", "en-GB"]

def extract_video_id(url):
    pattern = r"(?:v=|\/|youtu\.be\/)([0-9A-Za-z_-]{11}).*"
    match = re.search(pattern, url.strip())
    return match.group(1) if match else None


def get_best_transcript_text(video_id):
    """
    Auto-detects the best available transcript for any video.
    Tries English first, then Tamil, then any available language.
    Returns (text, source_lang_code).
    """
    ytt = YouTubeTranscriptApi()
    try:
        transcript_list = ytt.list(video_id)
    except TranscriptsDisabled:
        raise Exception("Transcripts are disabled for this video. Please try another video.")
    except Exception as e:
        raise Exception(f"Could not retrieve transcript list: {str(e)}")

    # Try preferred languages first
    for lang in TRANSCRIPT_LANG_PRIORITY:
        try:
            transcript = transcript_list.find_transcript([lang])
            fetched = transcript.fetch()
            text = " ".join([snippet.text for snippet in fetched])
            return text, transcript.language_code
        except NoTranscriptFound:
            continue

    # Fall back to whatever language is available
    for transcript in transcript_list:
        try:
            fetched = transcript.fetch()
            text = " ".join([snippet.text for snippet in fetched])
            return text, transcript.language_code
        except Exception:
            continue

    raise Exception("No usable transcript found for this video.")


def translate_text(text, source_lang, target_lang):
    """
    Translates text using the public Google Translate API.
    Splits into chunks of 4500 chars to respect URL limits.
    """
    if source_lang == target_lang:
        return text
    
    # Optional: correct standard lang codes for Google API if needed
    if source_lang == "ta": source_lang = "ta"
    
    CHUNK = 2000
    parts = [text[i:i + CHUNK] for i in range(0, len(text), CHUNK)]
    translated = []
    
    for part in parts:
        url = "https://translate.googleapis.com/translate_a/single"
        # Use POST to avoid URL length limits
        payload = {
            "client": "gtx",
            "sl": source_lang,
            "tl": target_lang,
            "dt": "t",
            "q": part
        }
        try:
            response = requests.post(url, data=payload, timeout=15)
            response.raise_for_status()
            data = response.json()
            if data and data[0]:
                for sentence in data[0]:
                    if sentence and sentence[0]:
                        translated.append(sentence[0])
        except Exception as e:
            logging.error(f"Translation chunk failed: {str(e)}")
            logging.error(traceback.format_exc())
            raise Exception("Translation API error. Please try again.")

    return " ".join(translated)


def summarize_english_text(text):
    """
    Summarizes English text using a local Mistral 7B via Ollama.
    Mistral has an 8k context window, allowing us to send much larger chunks or the whole text.
    """
    # 25000 characters is roughly 5k-6k tokens, safe for Mistral's 8k window
    chunk_size = 25000 
    text_chunks = [text[i:i + chunk_size] for i in range(0, len(text), chunk_size)]
    
    # We take the first chunk (covers up to ~30 mins of average talking speed video)
    main_text = text_chunks[0] if text_chunks else ""

    prompt = f"""You are a highly capable AI assistant. Provide a concise, well-structured, and highly detailed summary of the following video transcript. Extract the core arguments, main points, and any important conclusions. Format it clearly.

Transcript:
{main_text}

Summary:"""

    payload = {
        "model": MODEL_NAME,
        "prompt": prompt,
        "stream": False
    }

    try:
        logging.info(f"Sending request to Ollama ({MODEL_NAME})...")
        response = requests.post(OLLAMA_API_URL, json=payload, timeout=240)
        response.raise_for_status()
        data = response.json()
        return data.get("response", "").strip()
    except requests.exceptions.RequestException as e:
        logging.error(f"Ollama API request failed: {e}")
        raise Exception("Failed to connect to local Mistral AI. Please ensure Ollama is running (`ollama run mistral`).")


@app.route('/summarize', methods=['POST'])
def summarize_video():
    data = request.json
    url = data.get("url", "").strip()
    output_lang = data.get("language", "en")  # "en" or "ta" — controls OUTPUT language

    if not url:
        return jsonify({"error": "Please enter a YouTube URL."}), 400

    video_id = extract_video_id(url)
    if not video_id:
        return jsonify({"error": "Invalid YouTube URL. Please check and try again."}), 400

    if output_lang not in ("en", "ta"):
        return jsonify({"error": "Unsupported language. Choose English or Tamil."}), 400

    try:
        # Step 1: Auto-detect and fetch the best available transcript
        transcript_text, source_lang = get_best_transcript_text(video_id)

        # Step 2: Translate transcript to English if it's not already English
        source_base = source_lang.split("-")[0]
        if source_base != "en":
            transcript_text = translate_text(transcript_text, source_base, "en")

        # Step 3: Summarize in English
        english_summary = summarize_english_text(transcript_text)

        # Step 4: If user wants Tamil output, translate the English summary to Tamil
        if output_lang == "ta":
            final_summary = translate_text(english_summary, "en", "ta")
        else:
            final_summary = english_summary

        return jsonify({
            "summary": final_summary,
            "language_used": LANG_NAMES.get(output_lang, output_lang),
            "transcript_source": source_lang
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route('/check-languages', methods=['POST'])
def check_languages():
    """Returns available transcript languages for a video."""
    data = request.json
    url = data.get("url", "").strip()
    video_id = extract_video_id(url)
    if not video_id:
        return jsonify({"error": "Invalid YouTube URL"}), 400
    try:
        ytt = YouTubeTranscriptApi()
        transcript_list = ytt.list(video_id)
        available = [
            {"code": t.language_code, "name": t.language, "generated": t.is_generated}
            for t in transcript_list
        ]
        has_tamil = any(t["code"].startswith("ta") for t in available)
        has_english = any(t["code"].startswith("en") for t in available)
        return jsonify({"available": available, "has_tamil": has_tamil, "has_english": has_english})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


def perform_web_search(query):
    try:
        results = DDGS().text(query, max_results=3)
        snippets = []
        sources = []
        for r in results:
            snippets.append(f"Title: {r['title']}\\nSnippet: {r['body']}\\nURL: {r['href']}")
            sources.append(r['href'])
        return "\\n\\n".join(snippets), sources
    except Exception as e:
        logging.error(f"Search failed: {e}")
        return "", []


def ask_ollama_chat(messages):
    payload = {
        "model": MODEL_NAME,
        "messages": messages,
        "stream": False
    }
    resp = requests.post(OLLAMA_CHAT_URL, json=payload, timeout=240)
    resp.raise_for_status()
    return resp.json()["message"]["content"]


@app.route('/chat-video', methods=['POST'])
def chat_video():
    data = request.json
    url = data.get("url", "").strip()
    chat_history = data.get("messages", [])
    
    video_id = extract_video_id(url)
    if not video_id:
        return jsonify({"error": "Invalid URL."}), 400
        
    try:
        # 1. Fetch transcript context
        transcript_text, source_lang = get_best_transcript_text(video_id)
        
        source_base = source_lang.split("-")[0]
        if source_base != "en":
             transcript_text = translate_text(transcript_text, source_base, "en")
             
        if not chat_history:
             return jsonify({"error": "No question provided."}), 400
             
        system_prompt = f"""You are an advanced Video Analyst AI assistant.
You are given the transcript of a YouTube video to answer the user's questions about it.
If the information to answer the user's question is NOT found in the transcript, you MUST search the internet.
To search the internet, output EXACTLY the phrase:
<SEARCH>your concise search query</SEARCH>
and absolutely NOTHING else.

Transcript Snippet (up to 25000 chars):
{transcript_text[:25000]}
"""

        ollama_msgs = [{"role": "system", "content": system_prompt}]
        for msg in chat_history[-6:]: # Include last few messages for context
             ollama_msgs.append({"role": "assistant" if msg["role"] == "ai" else "user", "content": msg["content"]})
             
        # 2. Initial prompt inference
        response_content = ask_ollama_chat(ollama_msgs)
        urls_cited = []
        
        # 3. Handle specific search command if AI doesn't know
        search_match = re.search(r"<SEARCH>(.*?)</SEARCH>", response_content, re.IGNORECASE)
        if search_match:
            search_query = search_match.group(1).strip()
            logging.info(f"Triggering DuckDuckGo Web Search for query: {search_query}")
            search_results, sources = perform_web_search(search_query)
            urls_cited = sources
            
            if search_results:
                 ollama_msgs.append({"role": "assistant", "content": f"I am searching the web for: {search_query}"})
                 ollama_msgs.append({"role": "system", "content": f"Web Search Results for '{search_query}':\\n\\n{search_results}\\n\\nPlease answer the user's question using this new context."})
                 response_content = ask_ollama_chat(ollama_msgs)
            else:
                 response_content = "I tried to search the web for more information but couldn't find anything relevant."
                 
        # 4. Filter out any leftover search tags from the final string to make it clean for UI
        response_content = re.sub(r"<SEARCH>.*?</SEARCH>", "", response_content, flags=re.IGNORECASE).strip()

        return jsonify({
            "answer": response_content,
            "sources": urls_cited
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    app.run(debug=False, port=5000, use_reloader=False)