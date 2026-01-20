
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality } from '@google/genai';
import { Mic, Settings, Shield, ShieldOff, Globe, Activity, Power, Info, Video, VideoOff } from 'lucide-react';
import { AppState } from './types';
import { MODEL_NAME, SYSTEM_INSTRUCTION_BASE, FRAME_RATE, JPEG_QUALITY, DEFAULT_VOICE, LOUD_NOISE_THRESHOLD } from './constants';
import { decodeBase64, decodeAudioData, createPcmBlob } from './services/audioUtils';

const App: React.FC = () => {
  const [state, setState] = useState<AppState & { ip: string; isVoiceOnly: boolean }>({
    isFurtiveMode: false,
    isVoiceOnly: false,
    isConnected: navigator.onLine,
    isStreaming: false,
    userName: localStorage.getItem('sapo_user_name') || 'Jefferson',
    ip: 'Buscando...',
  });

  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolume] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioContextInRef = useRef<AudioContext | null>(null);
  const audioContextOutRef = useRef<AudioContext | null>(null);
  const sessionRef = useRef<any>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const frameIntervalRef = useRef<number | null>(null);

  const fetchSystemInfo = useCallback(async () => {
    try {
      const ipResponse = await fetch('https://api.ipify.org?format=json').catch(() => ({ json: () => ({ ip: 'Desconocida' }) }));
      const ipData = await (ipResponse as any).json();
      setState(prev => ({ ...prev, ip: ipData.ip }));
    } catch (e) {
      console.error("Info fetch failed", e);
    }
  }, []);

  useEffect(() => {
    fetchSystemInfo();
    const interval = setInterval(fetchSystemInfo, 60000);
    return () => clearInterval(interval);
  }, [fetchSystemInfo]);

  const initAudio = () => {
    if (!audioContextInRef.current) {
      audioContextInRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
    }
    if (!audioContextOutRef.current) {
      audioContextOutRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    }
  };

  const stopSession = useCallback(() => {
    if (frameIntervalRef.current) clearInterval(frameIntervalRef.current);
    setState(prev => ({ ...prev, isStreaming: false }));
    activeSourcesRef.current.forEach(s => {
      try { s.stop(); } catch(e) {}
    });
    activeSourcesRef.current.clear();
    sessionRef.current = null;
  }, []);

  const startSession = async () => {
    try {
      initAudio();
      setError(null);

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY || '' });
      const constraints = {
        audio: { 
          echoCancellation: true, 
          noiseSuppression: false, 
          autoGainControl: true,
          channelCount: 1
        }, 
        video: state.isVoiceOnly ? false : { facingMode: 'environment', width: 320, height: 240 } 
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);

      if (videoRef.current && !state.isVoiceOnly) {
        videoRef.current.srcObject = stream;
      }

      const systemInstruction = SYSTEM_INSTRUCTION_BASE
        .replace('{userName}', state.userName)
        .replace('{ip}', state.ip)
        .replace('{isFurtiveMode}', state.isFurtiveMode.toString());

      const sessionPromise = ai.live.connect({
        model: MODEL_NAME,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: DEFAULT_VOICE } } },
          systemInstruction,
        },
        callbacks: {
          onopen: () => {
            setState(prev => ({ ...prev, isStreaming: true }));
            
            const source = audioContextInRef.current!.createMediaStreamSource(stream);
            const inputGain = audioContextInRef.current!.createGain();
            inputGain.gain.value = 4.0; // High sensitivity for sound reception

            const analyser = audioContextInRef.current!.createAnalyser();
            const scriptProcessor = audioContextInRef.current!.createScriptProcessor(512, 1, 1); // Minimum buffer for ultra-fast response
            
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              let sum = 0;
              for(let i=0; i<inputData.length; i++) sum += inputData[i]*inputData[i];
              const rms = Math.sqrt(sum / inputData.length);
              setVolume(rms);
              
              const pcmBlob = createPcmBlob(inputData);
              sessionPromise.then(s => s.sendRealtimeInput({ media: pcmBlob }));
            };

            source.connect(inputGain);
            inputGain.connect(analyser);
            inputGain.connect(scriptProcessor);
            scriptProcessor.connect(audioContextInRef.current!.destination);

            if (!state.isVoiceOnly) {
              frameIntervalRef.current = window.setInterval(() => {
                if (videoRef.current && canvasRef.current) {
                  const ctx = canvasRef.current.getContext('2d');
                  if (ctx) {
                    canvasRef.current.width = 100;
                    canvasRef.current.height = 75;
                    ctx.drawImage(videoRef.current, 0, 0, 100, 75);
                    canvasRef.current.toBlob((blob) => {
                      if (blob) {
                        const reader = new FileReader();
                        reader.onloadend = () => {
                          const base64Data = (reader.result as string).split(',')[1];
                          sessionPromise.then(s => s.sendRealtimeInput({
                            media: { data: base64Data, mimeType: 'image/jpeg' }
                          }));
                        };
                        reader.readAsDataURL(blob);
                      }
                    }, 'image/jpeg', 0.2);
                  }
                }
              }, 1000 / FRAME_RATE);
            }
          },
          onmessage: async (message) => {
            const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData && audioContextOutRef.current) {
              const bytes = decodeBase64(audioData);
              const audioBuffer = await decodeAudioData(bytes, audioContextOutRef.current, 24000, 1);
              const source = audioContextOutRef.current.createBufferSource();
              source.buffer = audioBuffer;
              const gain = audioContextOutRef.current.createGain();
              gain.gain.value = state.isFurtiveMode ? 0.1 : 1.4;
              source.connect(gain);
              gain.connect(audioContextOutRef.current.destination);
              
              const now = audioContextOutRef.current.currentTime;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, now);
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              
              activeSourcesRef.current.add(source);
              source.onended = () => activeSourcesRef.current.delete(source);
            }
            if (message.serverContent?.interrupted) {
              activeSourcesRef.current.forEach(s => { try { s.stop(); } catch(e) {} });
              activeSourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onerror: () => setError("Reintentando..."),
          onclose: () => stopSession()
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err) {
      setError("Permisos denegados.");
    }
  };

  const toggleVoiceOnly = () => {
    const newVal = !state.isVoiceOnly;
    setState(p => ({ ...p, isVoiceOnly: newVal }));
    if (state.isStreaming) {
      stopSession();
      setTimeout(startSession, 200);
    }
  };

  return (
    <div className="flex flex-col h-screen w-full bg-black text-white font-mono overflow-hidden">
      {/* Translucent Viewfinder */}
      <div className="absolute inset-0 z-0 bg-neutral-950">
        {!state.isVoiceOnly ? (
          <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover opacity-90" />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-black/50">
            <div className="flex gap-1 items-end h-16">
              {[...Array(8)].map((_, i) => (
                <div key={i} className="w-1 bg-green-500/40 animate-pulse" style={{ height: `${20 + Math.random() * 80}%`, animationDelay: `${i * 0.1}s` }} />
              ))}
            </div>
          </div>
        )}
        <canvas ref={canvasRef} className="hidden" />
        
        {/* Transparent HUD Elements */}
        <div className="absolute inset-0 pointer-events-none p-2 flex flex-col justify-between">
          <div className="flex justify-between items-start">
            <div className="bg-black/10 border border-green-500/10 p-1 rounded backdrop-blur-[2px]">
              <div className="text-[7px] text-green-400/60 flex items-center gap-1 uppercase tracking-tighter">
                <Activity className="w-2 h-2 animate-pulse" />
                {state.isVoiceOnly ? 'VOICE_PRIORITY' : 'VISUAL_ACTIVE'}
              </div>
            </div>
            <div className="text-[7px] text-green-600/40 bg-black/10 p-1 border border-green-500/5 rounded text-right">
              ID: {state.userName.toUpperCase()}<br/>
              NET: {state.ip}
            </div>
          </div>
        </div>
      </div>

      {/* Persistent UI Controls (Very Translucent) */}
      <div className="relative z-10 flex flex-col h-full pointer-events-none">
        <div className="p-2 flex justify-between items-start pointer-events-auto">
          <button onClick={() => setShowSettings(true)} className="p-1.5 bg-black/20 rounded border border-white/5 backdrop-blur-[1px]">
            <Settings className="w-4 h-4 text-gray-500/80" />
          </button>
          
          <div className="flex flex-col gap-2">
            <button 
              onClick={() => setState(p => ({ ...p, isFurtiveMode: !p.isFurtiveMode }))}
              className={`p-1.5 rounded border transition-all backdrop-blur-[1px] ${state.isFurtiveMode ? 'bg-purple-600/30 border-purple-400/40' : 'bg-black/20 border-white/5'}`}
            >
              {state.isFurtiveMode ? <ShieldOff className="w-4 h-4 text-purple-300" /> : <Shield className="w-4 h-4 text-gray-500" />}
            </button>
            <button 
              onClick={toggleVoiceOnly}
              className={`p-1.5 rounded border transition-all backdrop-blur-[1px] ${state.isVoiceOnly ? 'bg-blue-600/30 border-blue-400/40' : 'bg-black/20 border-white/5'}`}
            >
              {state.isVoiceOnly ? <VideoOff className="w-4 h-4 text-blue-300" /> : <Video className="w-4 h-4 text-gray-500" />}
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col items-center justify-center">
          {!state.isStreaming ? (
            <button onClick={startSession} className="pointer-events-auto flex flex-col items-center gap-2 group">
              <div className="w-14 h-14 rounded-full bg-green-500/5 border border-green-500/30 flex items-center justify-center group-active:scale-95 transition-transform backdrop-blur-[1px]">
                <Power className="w-5 h-5 text-green-500/60" />
              </div>
              <span className="text-[8px] text-green-500/50 bg-black/20 px-2 py-0.5 rounded border border-green-500/10 uppercase tracking-widest">BOOT_SAPO</span>
            </button>
          ) : (
            <div className="flex flex-col items-center gap-4 pointer-events-auto cursor-pointer" onClick={stopSession}>
              <div className="relative flex items-center justify-center">
                <div className="absolute w-16 h-16 rounded-full border border-green-500/10 animate-ping" />
                <div className="w-10 h-10 rounded-full border border-green-500/30 flex items-center justify-center bg-black/10 backdrop-blur-[1px]">
                  <div className="bg-green-500/60 rounded-full transition-all duration-75" 
                       style={{ width: `${Math.max(15, Math.min(100, volume * 800))}%`, height: `${Math.max(15, Math.min(100, volume * 800))}%` }} />
                </div>
              </div>
              <span className="text-[7px] text-green-400/40 animate-pulse tracking-[0.2em] bg-black/10 px-2 py-0.5 border border-green-500/10 rounded uppercase">ACTIVE_COMMS</span>
            </div>
          )}
        </div>

        {error && <div className="p-1 bg-red-900/40 text-white/80 text-[7px] text-center pointer-events-auto backdrop-blur-sm uppercase">{error}</div>}
      </div>

      {/* Translucent Settings Dialog */}
      {showSettings && (
        <div className="absolute inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-6 pointer-events-auto">
          <div className="w-full max-w-xs space-y-4 bg-black/40 border border-white/10 p-5 rounded-2xl">
            <h2 className="text-[10px] font-bold border-b border-green-500/20 pb-1 flex items-center gap-2 text-green-500/80">
              <Info className="w-3 h-3" /> HUD_SYSTEM_CONFIG
            </h2>
            <div className="space-y-3">
              <div>
                <label className="text-[7px] text-gray-500 uppercase font-bold">User_ID</label>
                <input 
                  className="w-full bg-black/40 border border-white/10 p-2 rounded text-[10px] focus:border-green-500/50 outline-none text-white/80"
                  value={state.userName}
                  onChange={e => {
                    const n = e.target.value;
                    localStorage.setItem('sapo_user_name', n);
                    setState(p => ({ ...p, userName: n }));
                  }}
                />
              </div>
              <div className="text-[7px] text-gray-600 space-y-1 bg-black/20 p-2 rounded border border-white/5">
                <p>NETWORK: {state.ip}</p>
                <p>STATUS: OPTIMIZED_LATENCY</p>
                <p>GAIN: BOOST_4X</p>
                <p>LOCATION_TRACKING: DISABLED</p>
              </div>
            </div>
            <button 
              onClick={() => setShowSettings(false)}
              className="w-full py-2 bg-green-900/40 border border-green-500/20 text-green-500/80 font-bold uppercase text-[9px] rounded-lg hover:bg-green-800/40 transition-colors"
            >
              COMMIT_CHANGES
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
