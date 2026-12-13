const socket = io();
const $ = id => document.getElementById(id);
const status = message => $('status').textContent = message;
let roomCode = null, pc = null, joined = false, localStream = new MediaStream();
let makingOffer = false, ignoreOffer = false, isSettingRemoteAnswerPending = false, polite = false;
let pendingCandidates = [];
let rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const remoteVideo = $('remoteVideo');
const rtcConfigReady = fetch('/rtc-config').then(r => r.ok ? r.json() : null).then(c => { if (c?.iceServers?.length) rtcConfig = c; }).catch(() => {});
function controls(on) { ['front','back','mic','screen','location','stop','leave'].forEach(id => $(id).disabled = !on); }
function createPeer() {
  if (pc) pc.close();
  pc = new RTCPeerConnection(rtcConfig); pendingCandidates = [];
  localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  pc.ontrack = e => { if (e.streams[0]) remoteVideo.srcObject = e.streams[0]; };
  pc.onicecandidate = e => { if (e.candidate && joined) socket.emit('signal', { type:'candidate', payload:e.candidate }); };
  pc.onnegotiationneeded = async () => {
    try {
      makingOffer = true;
      await pc.setLocalDescription();
      socket.emit('signal', { type:'description', payload:pc.localDescription });
    } catch (e) { status('সংযোগ তৈরি হয়নি: ' + e.message); }
    finally { makingOffer = false; }
  };
  pc.onconnectionstatechange = () => {
    if (!pc) return;
    if (pc.connectionState === 'connected') status('দুই ফোনের সংযোগ হয়েছে।');
    if (['failed','disconnected'].includes(pc.connectionState)) status('সংযোগ বিচ্ছিন্ন। TURN সেটিংসসহ নেটওয়ার্ক পরীক্ষা করুন।');
  };
  return pc;
}
async function ensurePeer() { await rtcConfigReady; if (!pc) createPeer(); return pc; }
async function addStream(stream) {
  await ensurePeer();
  for (const track of stream.getTracks()) {
    const existing = localStream.getTracks().find(t => t.kind === track.kind && t.readyState === 'live');
    if (existing) {
      const sender = pc.getSenders().find(s => s.track === existing);
      if (sender) await sender.replaceTrack(track);
      localStream.removeTrack(existing); existing.stop();
    } else {
      pc.addTrack(track, localStream);
    }
    localStream.addTrack(track);
    track.onended = () => { localStream.removeTrack(track); const sender=pc?.getSenders().find(s=>s.track===track); if(sender) sender.replaceTrack(null).catch(()=>{}); status('একটি শেয়ার বন্ধ হয়েছে।'); };
  }
}
async function camera(facing) {
  if (!joined) return;
  try {
    await ensurePeer();
    // Android phones often cannot open the second camera while the first
    // camera track is still active. Stop the current video track first.
    const videoSender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    for (const track of localStream.getVideoTracks()) {
      localStream.removeTrack(track);
      track.stop();
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { exact: facing } },
        audio: false
      });
    } catch (firstError) {
      // Some Android camera drivers reject exact facingMode; retry with a preference.
      if (firstError.name !== 'OverconstrainedError' && firstError.name !== 'NotFoundError') throw firstError;
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing } },
        audio: false
      });
    }
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('ক্যামেরার ভিডিও পাওয়া যায়নি');
    if (videoSender) await videoSender.replaceTrack(track);
    else pc.addTrack(track, localStream);
    localStream.addTrack(track);
    track.onended = () => {
      localStream.removeTrack(track);
      const sender = pc?.getSenders().find(s => s.track === track);
      if (sender) sender.replaceTrack(null).catch(() => {});
      status('ক্যামেরা শেয়ার বন্ধ হয়েছে।');
    };
    status(facing === 'user' ? 'সামনের ক্যামেরা শেয়ার হচ্ছে।' : 'পেছনের ক্যামেরা শেয়ার হচ্ছে।');
  } catch(e) {
    status('ক্যামেরা চালু হয়নি: ' + (e.name === 'OverconstrainedError' ? 'এই ক্যামেরাটি পাওয়া যায়নি।' : e.message));
  }
}
async function startMic() {
  if (!joined) return;
  try { const s=await navigator.mediaDevices.getUserMedia({audio:true,video:false}); await addStream(s); status('মাইক্রোফোন শেয়ার হচ্ছে।'); }
  catch(e) { status('মাইক্রোফোন চালু হয়নি: '+e.message); }
}
async function startScreen() {
  if (!joined) return;
  try { const s=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false}); await addStream(s); status('স্ক্রিন শেয়ার হচ্ছে। ব্রাউজারের Stop চাপলেও শেয়ার বন্ধ হবে।'); }
  catch(e) { status('স্ক্রিন শেয়ার বাতিল বা অনুমতি প্রত্যাখ্যাত হয়েছে।'); }
}
function shareLocation() {
  if (!joined) return;
  if (!navigator.geolocation) return status('এই ব্রাউজারে লোকেশন সুবিধা নেই।');
  status('লোকেশন অনুমতির অপেক্ষায়…');
  navigator.geolocation.getCurrentPosition(pos => {
    const p={latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy};
    socket.emit('location:share',p);
    $('localLocation').textContent=`তোমার লোকেশন পাঠানো হয়েছে (নির্ভুলতা প্রায় ${Math.round(p.accuracy)} মিটার)।`;
    status('লোকেশন একবার পাঠানো হয়েছে।');
  }, e=>status('লোকেশন পাওয়া যায়নি বা অনুমতি দেওয়া হয়নি: '+e.message), {enableHighAccuracy:true,timeout:15000,maximumAge:0});
}
async function stopAll() {
  const tracks = localStream.getTracks();
  for (const track of tracks) {
    const sender=pc?.getSenders().find(s=>s.track===track);
    if (sender) { try { await sender.replaceTrack(null); } catch {} }
    track.stop(); localStream.removeTrack(track);
  }
  $('localLocation').textContent=''; status('এই ফোনের সব মিডিয়া শেয়ার বন্ধ করা হয়েছে।');
}
$('create').onclick=()=>{
  if(!socket.connected) return status('সার্ভারের সাথে সংযোগ নেই। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
  status('রুম তৈরি হচ্ছে…');
  socket.timeout(10000).emit('room:create',{},async(err,r)=>{
    if(err) return status('সার্ভার থেকে উত্তর আসেনি। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
    if(!r?.ok)return status('রুম তৈরি করা যায়নি।');
    roomCode=r.code; joined=true; controls(true); await ensurePeer();
    $('roomInfo').classList.remove('hidden'); $('roomInfo').textContent='রুম কোড: '+roomCode;
    status('রুম তৈরি হয়েছে। অন্য ফোনে কোড দিয়ে যোগ দিন।');
  });
};
$('join').onclick=()=>{
  if(!socket.connected) return status('সার্ভারের সাথে সংযোগ নেই। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
  const code=$('code').value.trim().toUpperCase();
  if(code.length!==8) return status('৮ অক্ষরের রুম কোড লিখুন।');
  status('রুমে যুক্ত হওয়ার চেষ্টা চলছে…');
  socket.timeout(10000).emit('room:join',{code},async(err,r)=>{
    if(err) return status('সার্ভার থেকে উত্তর আসেনি। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
    if(!r?.ok)return status(r?.error||'রুমে যোগ দেওয়া যায়নি।');
    roomCode=code; joined=true; controls(true); await ensurePeer(); status('রুমে যুক্ত হয়েছেন। অন্য ফোনের শেয়ার অপেক্ষা করুন।');
  });
};
$('front').onclick=()=>camera('user'); $('back').onclick=()=>camera('environment');
$('mic').onclick=startMic; $('screen').onclick=startScreen; $('location').onclick=shareLocation; $('stop').onclick=stopAll;
$('leave').onclick=async()=>{
  await stopAll(); socket.emit('room:leave'); if(pc){pc.close();pc=null;}
  joined=false; roomCode=null; controls(false); remoteVideo.srcObject=null;
  $('roomInfo').classList.add('hidden'); $('remoteLocation').textContent='অন্য ফোন লোকেশন শেয়ার করেনি।'; status('রুম ছেড়ে দিয়েছেন।');
};
socket.on('signal',async m=>{
  if(!joined || !m) return;
  if(!pc) await ensurePeer();
  try {
    if(m.type==='description') {
      const description=m.payload;
      const readyForOffer=!makingOffer && (pc.signalingState==='stable' || isSettingRemoteAnswerPending);
      const collision=description.type==='offer' && !readyForOffer;
      ignoreOffer=!polite && collision;
      if(ignoreOffer)return;
      isSettingRemoteAnswerPending=description.type==='answer';
      if (collision && polite) await pc.setLocalDescription({ type:'rollback' });
      await pc.setRemoteDescription(description); isSettingRemoteAnswerPending=false;
      for (const candidate of pendingCandidates) await pc.addIceCandidate(candidate);
      pendingCandidates=[];
      if(description.type==='offer') { await pc.setLocalDescription(); socket.emit('signal',{type:'description',payload:pc.localDescription}); }
    } else if(m.type==='candidate' && m.payload) {
      if(!pc.remoteDescription) pendingCandidates.push(m.payload);
      else { try { await pc.addIceCandidate(m.payload); } catch(e) { if(!ignoreOffer) throw e; } }
    }
  } catch(e) { status('সংযোগে সমস্যা: '+e.message); }
});
socket.on('location:received',p=>{ $('remoteLocation').textContent=`অন্য ফোন লোকেশন শেয়ার করেছে: ${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)} (নির্ভুলতা প্রায় ${p.accuracy?Math.round(p.accuracy):'অজানা'} মিটার)।`; });
socket.on('peer:ready',async(info={})=>{
  status('অন্য ফোন রুমে যুক্ত হয়েছে। সংযোগ তৈরি হচ্ছে…');
  try {
    await ensurePeer();
    if (info.peerId) polite = String(socket.id) > String(info.peerId);
    // One deterministic peer starts the initial negotiation; later collisions use perfect negotiation.
    if (info.peerId && String(socket.id) < String(info.peerId) && pc.signalingState === 'stable') {
      makingOffer=true; await pc.setLocalDescription(); socket.emit('signal',{type:'description',payload:pc.localDescription});
    }
  } catch(e) { status('সংযোগ শুরু করা যায়নি: '+e.message); }
  finally { makingOffer=false; }
});
socket.on('peer:left',()=>{ if(pc){pc.close();pc=null;} pendingCandidates=[]; remoteVideo.srcObject=null; $('remoteLocation').textContent='অন্য ফোন রুম ছেড়েছে।'; status('অন্য অংশগ্রহণকারী রুম ছেড়েছেন। নতুন ফোন যুক্ত হলে আবার সংযোগ হবে।'); });
socket.on('connect',()=>{
  if(!joined) status('সার্ভারের সাথে সংযোগ হয়েছে। রুম কোড দিয়ে যোগ দিন।');
});
socket.on('disconnect',()=>{
  if(joined){ joined=false; controls(false); if(pc){pc.close();pc=null;} pendingCandidates=[]; }
  status('সার্ভারের সংযোগ বিচ্ছিন্ন হয়েছে। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।');
});
socket.on('connect_error',()=>status('সার্ভারের সাথে সংযোগ হচ্ছে না। ইন্টারনেট বা সার্ভার পরীক্ষা করুন।'));
if(!navigator.mediaDevices)status('HTTPS-এ আধুনিক Chrome ব্যবহার করুন।');
