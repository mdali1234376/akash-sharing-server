const socket = io();
const $ = id => document.getElementById(id);
const status = msg => $('status').textContent = msg;
let joined=false, pc=null, localStream=new MediaStream(), pendingCandidates=[];
let makingOffer=false, polite=false, rtcConfig={iceServers:[{urls:'stun:stun.l.google.com:19302'}]};
const remoteVideo=$('remoteVideo');
const inviteToken=new URLSearchParams(location.search).get('invite');
fetch('/rtc-config').then(r=>r.ok?r.json():null).then(v=>{if(v?.iceServers?.length)rtcConfig=v;}).catch(()=>{});
function controls(on){['front','back','mic','screen','location','stop','leave'].forEach(id=>$(id).disabled=!on);}
function peer(){
 if(pc)pc.close();
 pc=new RTCPeerConnection(rtcConfig); pendingCandidates=[];
 localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));
 pc.ontrack=e=>{if(e.streams[0])remoteVideo.srcObject=e.streams[0];};
 pc.onicecandidate=e=>{if(e.candidate&&joined)socket.emit('signal',{type:'candidate',payload:e.candidate});};
 pc.onnegotiationneeded=async()=>{try{makingOffer=true;await pc.setLocalDescription();socket.emit('signal',{type:'description',payload:pc.localDescription});}catch(e){status('Connection error: '+e.message);}finally{makingOffer=false;}};
 pc.onconnectionstatechange=()=>{if(!pc)return;if(pc.connectionState==='connected')status('Connected securely.');if(['failed','disconnected'].includes(pc.connectionState))status('Connection lost. A TURN server may be needed on some networks.');};
}
async function ready(){if(!pc)peer();}
async function addMedia(stream){
 await ready();
 for(const track of stream.getTracks()){
  const old=localStream.getTracks().find(t=>t.kind===track.kind&&t.readyState==='live');
  if(old){const sender=pc.getSenders().find(s=>s.track===old);if(sender)await sender.replaceTrack(track);localStream.removeTrack(old);old.stop();}
  else pc.addTrack(track,localStream);
  localStream.addTrack(track);
  track.onended=()=>{localStream.removeTrack(track);const s=pc?.getSenders().find(x=>x.track===track);if(s)s.replaceTrack(null).catch(()=>{});status('A share was stopped.');};
 }
}
async function camera(facing){
 if(!joined)return;
 try{
  await ready();const sender=pc.getSenders().find(s=>s.track?.kind==='video');
  for(const t of localStream.getVideoTracks()){localStream.removeTrack(t);t.stop();}
  let stream;
  try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{exact:facing}},audio:false});}
  catch(e){if(!['OverconstrainedError','NotFoundError'].includes(e.name))throw e;stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:facing}},audio:false});}
  const track=stream.getVideoTracks()[0];if(!track)throw new Error('No camera video found.');
  if(sender)await sender.replaceTrack(track);else pc.addTrack(track,localStream);
  localStream.addTrack(track);track.onended=()=>{localStream.removeTrack(track);const s=pc?.getSenders().find(x=>x.track===track);if(s)s.replaceTrack(null).catch(()=>{});status('Camera sharing stopped.');};
  status(facing==='user'?'Front camera is sharing.':'Rear camera is sharing.');
 }catch(e){status('Camera could not start: '+e.message);}
}
async function stopAll(){
 for(const t of localStream.getTracks()){const s=pc?.getSenders().find(x=>x.track===t);if(s)try{await s.replaceTrack(null);}catch{}t.stop();localStream.removeTrack(t);}
 $('localLocation').textContent='';status('All sharing from this phone has stopped.');
}
function showInvite(link){
 $('shareLink').value=link;$('linkPanel').classList.remove('hidden');
 $('copyLink').disabled=false;
}
$('copyLink').onclick=async()=>{try{await navigator.clipboard.writeText($('shareLink').value);status('Sharing link copied. Send it to your wife.');}catch{$('shareLink').select();status('Select and copy the link.');}};
$('createLink').onclick=()=>{
 if(!socket.connected)return status('Server not connected. Refresh and try again.');
 status('Creating a secure link…');
 socket.timeout(10000).emit('invite:create',{},(err,r)=>{
  if(err||!r?.ok)return status(r?.error||'Could not create link.');
  showInvite(r.link);status('Link ready. It expires in 10 minutes. The invited person must tap Allow & Connect.');
 });
};
$('approve').onclick=()=>socket.timeout(10000).emit('invite:approve',{requestId:window.pendingRequest},(err,r)=>{if(err||!r?.ok)return status(r?.error||'Could not approve request.');$('requestPanel').classList.add('hidden');status('Request approved. Connecting…');});
$('deny').onclick=()=>{socket.emit('invite:deny',{requestId:window.pendingRequest},()=>{});$('requestPanel').classList.add('hidden');};
$('front').onclick=()=>camera('user');$('back').onclick=()=>camera('environment');
$('mic').onclick=async()=>{if(!joined)return;try{await addMedia(await navigator.mediaDevices.getUserMedia({audio:true,video:false}));status('Microphone is sharing.');}catch(e){status('Microphone permission was not granted: '+e.message);}};
$('screen').onclick=async()=>{if(!joined)return;try{await addMedia(await navigator.mediaDevices.getDisplayMedia({video:true,audio:false}));status('Screen sharing is active.');}catch{status('Screen sharing was cancelled or not allowed.');}};
$('location').onclick=()=>{if(!joined)return;if(!navigator.geolocation)return status('Location is unavailable in this browser.');status('Waiting for location permission…');navigator.geolocation.getCurrentPosition(p=>{socket.emit('location:share',{latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy});$('localLocation').textContent='Your location was sent once.';status('Location sent once.');},e=>status('Location unavailable: '+e.message),{enableHighAccuracy:true,timeout:15000,maximumAge:0});};
$('stop').onclick=stopAll;
$('leave').onclick=async()=>{await stopAll();socket.emit('room:leave');if(pc){pc.close();pc=null;}joined=false;controls(false);remoteVideo.srcObject=null;status('You left the sharing session.');};
socket.on('invite:incoming',d=>{window.pendingRequest=d.requestId;$('requestPanel').classList.remove('hidden');status('Your wife has requested to connect. Approve or deny below.');});
socket.on('invite:request-cancelled',()=>{$('requestPanel').classList.add('hidden');status('The connection request was cancelled.');});
socket.on('invite:denied',()=>status('The connection request was not approved.'));
socket.on('invite:closed',d=>{if(!joined)status(d.reason==='expired'?'This sharing link expired. Create a new one.':'The sharing link is no longer active.');});
socket.on('invite:accepted',()=>{joined=true;controls(true);$('requestPanel').classList.add('hidden');$('guestPanel').classList.add('hidden');status('The other phone accepted. The secure connection is starting.');});
socket.on('peer:ready',async info=>{await ready();polite=String(socket.id)>String(info.peerId);status('Both phones are ready. Connecting…');if(String(socket.id)<String(info.peerId)&&pc.signalingState==='stable'){try{makingOffer=true;await pc.setLocalDescription();socket.emit('signal',{type:'description',payload:pc.localDescription});}catch(e){status('Could not start connection: '+e.message);}finally{makingOffer=false;}}});
socket.on('signal',async m=>{if(!joined||!m)return;await ready();try{if(m.type==='description'){const d=m.payload;const readyOffer=!makingOffer&&(pc.signalingState==='stable'||pc.signalingState==='have-local-offer'&&d.type==='answer');const collision=d.type==='offer'&&!readyOffer;if(collision&&!polite)return;if(collision&&polite)await pc.setLocalDescription({type:'rollback'});await pc.setRemoteDescription(d);for(const c of pendingCandidates)await pc.addIceCandidate(c);pendingCandidates=[];if(d.type==='offer'){await pc.setLocalDescription();socket.emit('signal',{type:'description',payload:pc.localDescription});}}else if(m.type==='candidate'&&m.payload){if(!pc.remoteDescription)pendingCandidates.push(m.payload);else await pc.addIceCandidate(m.payload);}}catch(e){status('Connection error: '+e.message);}});
socket.on('location:received',p=>{$('remoteLocation').textContent='Other phone shared location: '+p.latitude.toFixed(5)+', '+p.longitude.toFixed(5);});
socket.on('peer:left',()=>{if(pc){pc.close();pc=null;}pendingCandidates=[];remoteVideo.srcObject=null;status('The other phone left the session.');});
socket.on('connect',()=>{
 if(inviteToken)status('This private link is ready. Tap Allow & Connect to share camera and microphone.');
 else status('Connected to server. Create a link to invite the other phone.');
});
$('allowConnect').onclick=async()=>{
 if(!inviteToken||!socket.connected)return status('The link or server connection is unavailable.');
 $('allowConnect').disabled=true;status('Waiting for camera and microphone permission…');
 try{
  const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'user'}},audio:true});
  localStream=stream;status('Permission granted. Connecting securely…');
  socket.timeout(10000).emit('invite:request',{token:inviteToken},(err,r)=>{
   if(err||!r?.ok){for(const t of stream.getTracks())t.stop();localStream=new MediaStream();$('allowConnect').disabled=false;status(r?.error||'Could not connect.');}
   else status('Connected. Your camera and microphone are being shared. Tap Stop All Sharing to stop.');
  });
 }catch(e){$('allowConnect').disabled=false;status('Camera and microphone permission is required to connect: '+e.message);}
};
socket.on('disconnect',()=>{if(joined){joined=false;controls(false);if(pc){pc.close();pc=null;}}status('Server connection lost. Refresh this page to reconnect.');});
socket.on('connect_error',()=>status('Cannot connect to the server. Check internet or server status.'));
if(inviteToken){$('createPanel').classList.add('hidden');$('guestPanel').classList.remove('hidden');}
if(!navigator.mediaDevices)status('Use HTTPS and a recent version of Chrome.');
