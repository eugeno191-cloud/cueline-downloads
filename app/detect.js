/* Cue Trax: listens to a new song and works out its tempo, meter, bar 1, key and sections.

   1. LISTENER runs in a worker: tempo, meter, bar 1 and key, plus the chords and tone colour that step 2 needs.
   2. suggest() finds the sections from the music: where the sound or the chords change, and where parts that come back
      begin and end, preferring the 4, 8 and 16 bar lengths songs are written in. Parts that repeat get the same name.
   3. fromGuide() is used when the song has a guide (cue) track: the names spoken on it ("Chorus … 2, 3, 4") are the
      arrangement, so they win over anything guessed from the music.

   Nothing in here changes a saved song. It only answers questions; index.html decides when to use the answer. */
(function(root){
'use strict';

function LISTENER(){
  function fft(re,im){const n=re.length;
    for(let i=1,j=0;i<n;i++){let bit=n>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t}}
    for(let len=2;len<=n;len<<=1){const h=len>>1,ang=-2*Math.PI/len;
      for(let j=0;j<h;j++){const cr=Math.cos(ang*j),ci=Math.sin(ang*j);
        for(let i=j;i<n;i+=len){const b=i+h,xr=re[b]*cr-im[b]*ci,xi=re[b]*ci+im[b]*cr;re[b]=re[i]-xr;im[b]=im[i]-xi;re[i]+=xr;im[i]+=xi}}}}
  const hann=N=>{const w=new Float32Array(N);for(let i=0;i<N;i++)w[i]=.5-.5*Math.cos(2*Math.PI*i/N);return w};
  function onsets(x,sr){ // spectral flux, plus a bass-only flux for finding the downbeat
    const N=1024,H=128,nf=Math.max(0,Math.floor((x.length-N)/H)),win=hann(N),B=N/2,prev=new Float32Array(B);
    const flux=new Float32Array(nf),low=new Float32Array(nf),re=new Float64Array(N),im=new Float64Array(N),lo0=Math.ceil(40*N/sr),lo1=Math.floor(180*N/sr);
    for(let f=0;f<nf;f++){const o=f*H;for(let i=0;i<N;i++){re[i]=x[o+i]*win[i];im[i]=0}fft(re,im);let fl=0,lw=0;
      for(let k=1;k<B;k++){const m=Math.log(1+100*Math.sqrt(re[k]*re[k]+im[k]*im[k])),d=m-prev[k];prev[k]=m;if(d>0){fl+=d;if(k>=lo0&&k<=lo1)lw+=d}}
      flux[f]=fl;low[f]=lw}
    return{flux:detrend(flux,20),low:detrend(low,20),fps:sr/H,lag:.78*N/sr}}
  function detrend(a,w){const n=a.length,ps=new Float64Array(n+1),o=new Float32Array(n);for(let i=0;i<n;i++)ps[i+1]=ps[i]+a[i];
    for(let i=0;i<n;i++){const l=Math.max(0,i-w),r=Math.min(n,i+w+1),m=(ps[r]-ps[l])/(r-l);o[i]=Math.max(0,a[i]-m)}return o}
  const at=(a,t)=>{const i=Math.floor(t),f=t-i;return i>=0&&i+1<a.length?a[i]*(1-f)+a[i+1]*f:0};
  function comb(o,P,ph){let s=0,c=0;for(let t=ph;t<o.length-1;t+=P){s+=at(o,t);c++}return c?s/c:0}
  function bestPhase(o,P,steps){let b={s:-1,ph:0};for(let i=0;i<steps;i++){const ph=i*P/steps,s=comb(o,P,ph);if(s>b.s)b={s,ph}}return b}
  function tempo(o,low,fps){
    const n=o.length,minL=Math.floor(fps*60/200),maxL=Math.ceil(fps*60/50),ac=new Float64Array(2*maxL+2);
    for(let L=minL;L<=Math.min(2*maxL+1,n-1);L++){let s=0;for(let i=0;i+L<n;i++)s+=o[i]*o[i+L];ac[L]=s/(n-L)}
    let bestL=minL,bs=-1;
    for(let L=minL;L<=maxL;L++){const bpm=60*fps/L,prior=Math.exp(-.5*Math.pow(Math.log2(bpm/96)/.8,2)),sc=prior*(ac[L]+.5*(ac[2*L]||0));if(sc>bs){bs=sc;bestL=L}}
    const bpm0=60*fps/bestL;
    let best={s:-1,bpm:bpm0,ph:0}; // refine against the whole song: click-based tracks hold a steady tempo
    for(let bpm=bpm0*.96;bpm<=bpm0*1.04;bpm+=.02){const b=bestPhase(o,60*fps/bpm,40);if(b.s>best.s)best={s:b.s,bpm,ph:b.ph}}
    const near=best.bpm;for(let bpm=near-.03;bpm<=near+.03;bpm+=.005){const b=bestPhase(o,60*fps/bpm,64);if(b.s>best.s)best={s:b.s,bpm,ph:b.ph}}
    let bpm=best.bpm;if(bpm>170)bpm/=2;if(bpm<56)bpm*=2;
    /* A beat counted in threes against twos (Praise at 127 heard as 84.67) lands on real hits too, so it scores well.
       The tell: nothing at all happens halfway between its beats, or the tempo 3/2 as fast fits better. */
    const b1=bestPhase(o,60*fps/bpm,64),b3=bestPhase(o,40*fps/bpm,64),b2=bestPhase(o,90*fps/bpm,64);
    if(b3.s>1.1*b1.s)bpm*=1.5;
    else if(comb(o,60*fps/bpm,b1.ph+30*fps/bpm)<.05*b1.s&&b3.s>.65*b1.s)bpm*=bpm*.75>=56?.75:1.5;
    if(bpm>175)bpm/=2;
    /* Most tracks were made at a whole number, but not all: 69.05 taken as 69 puts the last marker well off the beat.
       So the whole number is used only when it fits the entire song as well as the measured tempo does. */
    const whole=Math.round(bpm),fit=b=>bestPhase(o,60*fps/b,96).s;
    bpm=Math.abs(bpm-whole)<.3&&fit(whole)>.93*fit(bpm)?whole:Math.round(bpm*100)/100;
    /* How many beats until the song repeats itself says what it is counted in. A song in four is as much like itself 4 and
       8 beats later as it gets; one in three is at 3 and 6. In 6/8 half of those three fits better than one or two beats do, which it never does in 3/4.
       A song that only comes round after 8 beats is being counted twice too fast (Nara at 158 is really 79). */
    const A=[repeats(o),repeats(low)],r=k=>(A[0](60*fps/bpm*k)+A[1](60*fps/bpm*k))/2;let beats=4;
    if(r(3)+r(6)-r(4)-r(8)>.2){beats=3;if(r(1.5)>Math.max(r(1),r(2))&&2*bpm<=240){beats=6;bpm*=2}}
    else if(bpm>150||bpm>=130&&r(8)-r(4)>.18)bpm/=2;
    const P=60*fps/bpm;if(beats===6)return{bpm,P,beats,ph:bestPhase(o,P,48).ph};
    let ph=bestPhase(o,P,96).ph;
    /* Syncopated songs hit almost as hard between the beats as on them. The kick and bass tell which is which. */
    const h=(ph+P/2)%P;if(comb(o,P,h)>.7*comb(o,P,ph)&&comb(low,P,h)>1.15*comb(low,P,ph))ph=h;
    return{bpm,P,ph,beats}}
  function repeats(a){ // how much the song is like itself this many frames later, from 0 to 1
    const n=a.length,o=new Float32Array(n);let m=0,q=0;for(let i=2;i<n-2;i++)o[i]=(a[i-2]+2*a[i-1]+3*a[i]+2*a[i+1]+a[i+2])/9;
    for(const v of o)m+=v/n;for(const v of o)q+=(v-m)**2/n;
    return L=>{let s=0,c=0;for(let i=0;i+L<n-1;i++){s+=(o[i]-m)*(at(o,i+L)-m);c++}return c>L?s/c/(q||1):0}}
  const z=a=>{const m=a.reduce((x,y)=>x+y,0)/(a.length||1),sd=Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0)/(a.length||1))||1;return a.map(v=>(v-m)/sd)};
  const capped=a=>{const s=[...a].sort((x,y)=>x-y),t=s[Math.floor(.98*(s.length-1))]||0;return a.map(v=>Math.min(v,t))};
  function downbeat(o,low,P,ph,M,fps,lag,sp,starts){
    // starts: [beat, weight]: where the recording and its first sound begin, in beats after the first one heard. Most tracks are cut to begin on a bar line, so a close call goes to that beat.
    // per beat: kick/bass weight, how much the harmony changes (chords usually change on beat 1), and where whole sections turn
    const lowA=[],C=[],E=[];
    for(let t=ph;t<o.length-1;t+=P){let m=0;for(let d=-3;d<=3;d++)m=Math.max(m,at(low,Math.round(t)+d));lowA.push(m);
      const a=Math.max(0,Math.min(sp.n-1,Math.round((t/fps+lag)*sp.fps))),b=Math.max(a+1,Math.min(sp.n,Math.round(((t+P)/fps+lag)*sp.fps)));
      const c=new Float64Array(12),e=new Float64Array(16);for(let f=a;f<b;f++){for(let i=0;i<12;i++)c[i]+=sp.chroma[f*12+i]/(b-a);for(let i=0;i<16;i++)e[i]+=sp.bands[f*16+i]/(b-a)}C.push(c);E.push(e.map(v=>10*Math.log10(v+1e-3)))}
    const n=C.length;if(n<16)return{d:0,c:0};
    const centre=(M,k,flat)=>{for(let i=0;i<k;i++){let m=0;for(const r of M)m+=r[i]/n;let s=0;for(const r of M)s+=(r[i]-m)**2/n;s=flat?1:Math.sqrt(s)+3;for(const r of M)r[i]=(r[i]-m)/s}};
    centre(C,12,true);centre(E,16,false);
    const sum=(M,a,b)=>{const r=new Float64Array(M[0].length);for(let i=a;i<b;i++)for(let k=0;k<r.length;k++)r[k]+=M[i][k]/(b-a);return r};
    const change=(M,w,angle)=>M.map((_,k)=>{if(k<w||k+w>n)return 0;const a=sum(M,k-w,k),b=sum(M,k,k+w);let ab=0,aa=0,bb=0,d=0;
      for(let i=0;i<a.length;i++){ab+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];d+=(a[i]-b[i])**2}return angle?1-ab/(Math.sqrt(aa*bb)+1e-9):Math.sqrt(d)});
    const w=M===6?3:2,zc=z(capped(change(C,w,true))),zl=z(capped(lowA)),zs=z(change(C,2*M,true).map(v=>v*v)),ze=z(change(E,2*M,false).map(v=>v**3));let best={c:-1e9,d:0};
    // chords often go round in two bars, with the biggest change at the start of every other one
    for(let d=0;d<M;d++){let s=0,c=0;const two=[0,0];for(let k=d;k<n;k+=M){s+=zc[k]+.6*zl[k]+.3*zs[k]+.3*ze[k];two[c%2]+=zc[k];c++}
      let all=s/c+.3*Math.abs(two[0]-two[1])/c;for(const[b,v]of starts){const near=Math.round(b);if(Math.abs(b-near)<.12&&((near%M)+M)%M===d)all+=v}
      if(all>best.c)best={c:all,d}}
    return best}
  function spectrum(x,sr,want){ // chords (12 notes) and tone colour (16 half-octave bands), about ten times a second
    const N=4096,H=1024,n=Math.max(0,Math.floor((x.length-N)/H)),win=hann(N),re=new Float64Array(N),im=new Float64Array(N),pcs=[],bd=[];
    const chroma=want.chroma?new Float32Array(n*12):null,bands=want.bands?new Float32Array(n*16):null;
    for(let k=1;k<N/2;k++){const f=k*sr/N;pcs[k]=f<55||f>1760?-1:(((Math.round(69+12*Math.log2(f/440)))%12)+12)%12;bd[k]=Math.max(0,Math.min(15,Math.floor(Math.log2(f/40)*2)))}
    for(let f=0;f<n;f++){const o=f*H;for(let i=0;i<N;i++){re[i]=x[o+i]*win[i];im[i]=0}fft(re,im);
      for(let k=1;k<N/2;k++){const p=re[k]*re[k]+im[k]*im[k];if(chroma&&pcs[k]>=0)chroma[f*12+pcs[k]]+=Math.sqrt(Math.sqrt(p));if(bands)bands[f*16+bd[k]]+=p}}
    return{chroma,bands,n,fps:sr/H,lag:(N/2)/sr}}
  /* The notes of the song, for finding its key. Only the peaks of a long, sharp spectrum count, each at its exact pitch: neighbouring
     low notes ran into each other before, and the blur alone could move a song a fifth up (Nara, in F#, was heard as Db). */
  function notes(x,sr){
    const N=8192,H=4096,n=Math.max(0,Math.floor((x.length-N)/H)),win=hann(N),re=new Float64Array(N),im=new Float64Array(N),mag=new Float64Array(N/2),all=[];let c=0,s=0;
    for(let f=0;f<n;f++){for(let i=0;i<N;i++){re[i]=x[f*H+i]*win[i];im[i]=0}fft(re,im);for(let k=0;k<N/2;k++)mag[k]=Math.sqrt(re[k]*re[k]+im[k]*im[k]);
      const pk=[];let top=0;for(let k=Math.ceil(55*N/sr);k<1760*N/sr;k++)if(mag[k]>.02&&mag[k]>mag[k-1]&&mag[k]>=mag[k+1]){
        const a=Math.log(mag[k-1]+1e-9),b=Math.log(mag[k]),d=Math.log(mag[k+1]+1e-9),hz=(k+.5*(a-d)/(a-2*b+d))*sr/N,t=12*Math.log2(hz/440);pk.push([t,mag[k]]);top=Math.max(top,mag[k]);
        if(hz>150){c+=Math.sqrt(mag[k])*Math.cos(2*Math.PI*t);s+=Math.sqrt(mag[k])*Math.sin(2*Math.PI*t)}}
      all.push([pk,top])}
    const tune=Math.atan2(s,c)/(2*Math.PI),out=new Float64Array(12); // recordings aren't always at 440
    for(const[pk,top]of all){const v=new Float64Array(12);for(const[t,a]of pk){if(a<top*.02)continue;const r=Math.round(t-tune),d=t-tune-r;v[((r+9)%12+12)%12]+=a*Math.exp(-12.5*d*d)}
      const l=Math.sqrt(v.reduce((p,q)=>p+q*q,0))||1;for(let i=0;i<12;i++)out[i]+=v[i]/l}
    return out}
  function key(notes){ // the key whose scale, and above all whose 1, 3 and 5, fits the notes best
    const MAJ=[1.6,0,1,0,1.2,1,0,1.25,0,1,0,1],MIN=[1.6,0,1,1.2,0,1,0,1.25,1,0,1,.15];
    const corr=(prof,r)=>{const b=[];for(let i=0;i<12;i++)b.push(prof[((i-r)%12+12)%12]);
      const ma=notes.reduce((x,y)=>x+y)/12,mb=b.reduce((x,y)=>x+y)/12;let s=0,da=0,db=0;for(let i=0;i<12;i++){s+=(notes[i]-ma)*(b[i]-mb);da+=(notes[i]-ma)**2;db+=(b[i]-mb)**2}return s/Math.sqrt(da*db||1)};
    const all=[];for(let r=0;r<12;r++){all.push({pc:r,minor:false,c:corr(MAJ,r)+.05});all.push({pc:r,minor:true,c:corr(MIN,r)})}
    all.sort((a,b)=>b.c-a.c);return{...all[0],sure:all[0].c>.75&&all[0].c-all[1].c>.04}}
  onmessage=e=>{const{mix,ton,sr}=e.data;
    try{const same=ton===mix,sp=spectrum(mix,sr,{bands:true,chroma:same});if(!same)sp.chroma=spectrum(ton,sr,{chroma:true}).chroma;
      const on=onsets(mix,sr),t=tempo(on.flux,on.low,on.fps),per=60/t.bpm,k=key(notes(ton,sr));let top=0;for(const v of mix)top=Math.max(top,Math.abs(v));
      const first=Math.max(0,mix.findIndex(v=>Math.abs(v)>top*.03))/sr;// when the first sound is heard
      const t0=t.ph/on.fps+on.lag,md=downbeat(on.flux,on.low,t.P,t.ph,t.beats,on.fps,on.lag-sp.lag,sp,[[-t0/per,.3],[(first-t0)/per,.2]]);
      const down=t0+md.d*per,bar=t.beats*per;
      postMessage({ok:true,bpm:t.bpm,beats:t.beats,offset:bar-((down%bar)+bar)%bar<.035?0:((down%bar)+bar)%bar,pc:k.pc,minor:k.minor,keySure:k.sure,chroma:sp.chroma,bands:sp.bands,chFps:sp.fps,chLag:sp.lag},[sp.chroma.buffer,sp.bands.buffer])}
    catch(err){postMessage({ok:false,error:String(err)})}};
}

const CUE=/click|guide|cue|count|metronome/i,VOX=/voc|vox|lead|bgv|choir|sing|vocal|alto|tenor|soprano/i;

/* ---------- sections from the music ---------- */
// bars: { H: chords per beat [bar][beat][12], E: tone colour [bar][16], P: stem levels [bar][stem] or null, loud: [bar], vox: [bar] or null }
function split(bars){
  const n=bars.H.length,B=bars.H[0].length;
  const mean=(a,s,e)=>{const m=new Float64Array(a[0].length);for(let i=s;i<e;i++)for(let k=0;k<m.length;k++)m[k]+=a[i][k]/(e-s);return m};
  const dist=(a,b)=>{let s=0;for(let k=0;k<a.length;k++)s+=(a[k]-b[k])**2;return Math.sqrt(s/a.length)},dot=(a,b)=>{let s=0;for(let k=0;k<a.length;k++)s+=a[k]*b[k];return s};
  const unit=v=>{const l=Math.sqrt(dot(v,v))||1;return v.map(x=>x/l)},cos=(a,b)=>dot(unit(a),unit(b));
  // the chords, beat by beat, without the notes the whole song shares (those make every part look alike)
  const avg=new Float64Array(12);for(const b of bars.H)for(const c of b){const u=unit(c);for(let k=0;k<12;k++)avg[k]+=u[k]/(n*B)}
  const Hb=bars.H.map(b=>b.map(c=>unit(unit(c).map((x,k)=>x-avg[k])))),Hf=Hb.map(b=>b.flat()),Hm=Hb.map(b=>{const m=new Array(12).fill(0);for(const c of b)c.forEach((x,k)=>m[k]+=x);return m});
  const level=(M,floor)=>{const K=M[0].length,out=M.map(r=>[...r]);for(let k=0;k<K;k++){let m=0,s=0;for(const r of M)m+=r[k]/n;for(const r of M)s+=(r[k]-m)**2/n;s=Math.sqrt(s)+floor;for(const r of out)r[k]=Math.max(-3,Math.min(3,(r[k]-m)/s))}return out};
  const E=level(bars.E,2),P=bars.P?level(bars.P,.15):null,T=E.map((e,i)=>P?[...e.map(x=>x*Math.sqrt(P[0].length/e.length)*.7),...P[i]]:e);
  const S=Hf.map(a=>Hf.map(b=>dot(a,b)/B)); // how alike the chords of any two bars are
  const norm=v=>{const m=v.reduce((a,b)=>a+b,0)/n,s=Math.sqrt(v.reduce((a,b)=>a+(b-m)**2,0)/n)||1;return v.map(x=>Math.max(-1,Math.min(3,(x-m)/s)))};
  const change=(f,w)=>norm(Array.from({length:n},(_,i)=>i<2||i>n-2?0:f(Math.max(0,i-w),i,Math.min(n,i+w))));
  const rep=Array.from({length:n},(_,i)=>{const r=new Float64Array(n);for(let l=2;l<n;l++)r[l]=Math.max(0,S[i][(i+l)%n]-.35);return r});
  const sound=change((a,i,b)=>dist(mean(T,a,i),mean(T,i,b)),4),hit=change((a,i,b)=>dist(mean(T,a,i),mean(T,i,b)),1),
    chords=change((a,i,b)=>1-cos(mean(Hm,a,i),mean(Hm,i,b)),4),repeats=change((a,i,b)=>dist(mean(rep,a,i),mean(rep,i,b)),4);
  const turn=sound.map((v,i)=>v+.6*hit[i]+.5*chords[i]+.8*repeats[i]-1);
  // how natural a section of this many bars is
  const len=L=>L<4?-2.5:L===4?-.2:L===8?1:L===16?.9:L===12?.4:L===6||L===10?-.7:L>16?-.25*(L-16)-(L%4?.8:0):L%2?-1.6:-.7;
  // the best set of cuts for the whole song at once
  const best=new Float64Array(n+1).fill(-1e9),from=new Int32Array(n+1);best[0]=0;
  for(let e=2;e<=n;e++)for(let s=Math.max(0,e-40);s<e-1;s++){const l=len(e-s),v=best[s]+(e===n?Math.max(-.7,l):s===0?Math.max(-.8,l):l)+(e<n?turn[e]:0);if(v>best[e]){best[e]=v;from[e]=s}}
  const cuts=[];for(let e=n;e>0;e=from[e])cuts.unshift(from[e]);
  return{segs:cuts.map((a,i)=>({a,b:cuts[i+1]??n,i})),S,T,dist,mean,n}}

function nameParts({segs,S,T,dist,mean,n},bars){
  const avg=(v,g)=>{let s=0;for(let i=g.a;i<g.b;i++)s+=v[i];return s/(g.b-g.a)};
  for(const g of segs){g.len=g.b-g.a;g.loud=avg(bars.loud,g);g.vox=bars.vox?avg(bars.vox,g):null;g.t=mean(T,g.a,g.b)}
  // two parts are the same when their chords go by in the same order and they sound about as full
  const chords=(x,y)=>{const L=Math.min(x.len,y.len);let top=-1;
    for(const[p,q]of[[0,0],...(x.len>L+3?[[x.len-L,0]]:[]),...(y.len>L+3?[[0,y.len-L]]:[])]){let s=0;for(let i=0;i<L;i++)s+=S[x.a+p+i][y.a+q+i];top=Math.max(top,s/L)}return top};
  const M=segs.map(x=>segs.map(y=>x===y?1:chords(x,y)-.45*Math.max(0,dist(x.t,y.t)-.45)));
  const group=th=>{const G=segs.map(g=>[g]);for(;;){let b=th,p=null;
    for(let i=0;i<G.length;i++)for(let j=i+1;j<G.length;j++){let s=0;for(const x of G[i])for(const y of G[j])s+=M[x.i][y.i];s/=G[i].length*G[j].length;if(s>b){b=s;p=[i,j]}}
    if(!p)return G;G[p[0]].push(...G[p[1]]);G.splice(p[1],1)}};
  const bl=g=>g.reduce((a,s)=>a+s.len,0);
  // the same chords all the way through: ask for a closer match, so the fuller parts come apart from the quieter ones
  let G=group(.4);for(let th=.46;th<.8&&Math.max(...G.map(bl))>n*.65;th+=.06)G=group(th);
  G.forEach((g,c)=>g.forEach(s=>s.c=c));
  const rk=segs.map(g=>g.loud),rank=g=>rk.filter(v=>v<g.loud).length/Math.max(1,rk.length-1),noVox=g=>g.vox!==null&&g.vox<.25;
  const last=segs.length-1,name=(g,x)=>{if(!g.name)g.name=x};let joined=false;
  if(segs.length>1&&segs[0].len<=9)name(segs[0],'Intro');
  if(segs.length>2&&segs[0].len<=2&&segs[1].len<=9){segs[1].name='Intro';joined=true} // a count-in and the intro after it
  if(segs.length>2){const e=segs[last];if(e.len<=2)name(e,'Ending');else if(e.len<=9&&(rank(e)<.5||noVox(e)||segs.filter(s=>s.c===e.c).length===1))name(e,'Outro')}
  // chorus: a full-sounding part that comes back, and isn't what the song opens with
  const first=segs.find(g=>!g.name),cand=G.map(g=>g.filter(s=>!s.name&&!noVox(s))).filter(g=>g.length);
  if(cand.length){const score=g=>{const l=bl(g);return g.reduce((a,s)=>a+rank(s)*s.len,0)/l+(g.length>1?.35:0)+Math.min(.3,l/n)-(cand.length>1&&g.includes(first)?.4:0)-Math.max(0,Math.min(...g.map(s=>s.a))/n-.55)};
    cand.sort((a,b)=>score(b)-score(a));cand[0].forEach(s=>s.name='Chorus')}
  const cho=segs.filter(g=>g.name==='Chorus'),fc=cho.length?cho[0].i:-1,v0=segs.find((g,i)=>!g.name&&!noVox(g)&&(fc<0||i<fc));
  if(v0)segs.forEach(g=>{if(g.c===v0.c)name(g,'Verse')});
  const second=cho.length>1?cho.find((g,k)=>k>0&&g.i>cho[k-1].i+1)||cho[1]:null;
  segs.forEach((g,i)=>{if(g.name)return;const nx=segs[i+1],same=segs.filter(s=>s.c===g.c&&!s.name);
    if(noVox(g))return g.name=g.len<=4?'Turnaround':'Instrumental';
    if(g.len<=8&&nx&&nx.name==='Chorus'&&i>0&&segs[i-1].name==='Verse'&&(i<fc||same.length>1))return same.forEach(s=>{const y=segs[s.i+1];if(y&&y.name==='Chorus')name(s,'Pre-Chorus')});
    if(fc>=0&&i<fc)return g.name='Verse';
    if(g.len<=4)return g.name='Turnaround';
    if((second&&i>second.i)||g.a>n*.5)return same.forEach(s=>{if(s.i>=i)name(s,'Bridge')});
    const near=k=>Math.max(-1,...segs.filter(s=>s.name===k).map(s=>M[i][s.i]));g.name=near('Verse')>=near('Chorus')-.1?'Verse':'Chorus'}); // whichever it's more like
  return segs.filter(g=>!(joined&&g.i===1)).map(g=>({name:g.name,bar:g.a}))}

function sections(bars){return bars.H.length<6?[]:nameParts(split(bars),bars)}

// tracks: [{ name, buffer }], an: the LISTENER's answer. Returns [{ name, start }] with start in seconds.
function suggest(tracks,bpm,beats,offset,dur,an){
  const bar=beats*60/bpm,n=Math.floor((dur-offset)/bar+.05);if(n<6||n>1500||!an||!an.chroma||!an.bands)return[];
  const nf=an.chroma.length/12,agg=(M,K,t0,t1)=>{const o=new Array(K).fill(0),a=Math.max(0,Math.min(nf-1,Math.round((t0-an.chLag)*an.chFps))),b=Math.min(nf,Math.max(a+1,Math.round((t1-an.chLag)*an.chFps)));
    for(let f=a;f<b;f++)for(let k=0;k<K;k++)o[k]+=M[f*K+k]/(b-a);return o};
  const H=[],E=[],loud=[];for(let i=0;i<n;i++){const s=offset+i*bar;H.push(Array.from({length:beats},(_,q)=>agg(an.chroma,12,s+q*bar/beats,s+(q+1)*bar/beats)));
    const e=agg(an.bands,16,s,s+bar);E.push(e.map(v=>10*Math.log10(v+1e-3)));loud.push(10*Math.log10(e.reduce((a,v)=>a+v,0)+1e-3))}
  const st=tracks.filter(t=>!CUE.test(t.name));let P=null,vox=null;
  if(st.length>1){ // separate stems: which ones play in each bar, from 0 (silent) to 1 (as loud as that stem gets)
    const L=st.map(t=>{const b=t.orig||t.buffer,sr=b.sampleRate,v=[];
      for(let i=0;i<n;i++){const a=Math.max(0,Math.floor((offset+i*bar)*sr)),e=Math.min(b.length,Math.floor((offset+(i+1)*bar)*sr));let q=0,c=0;
        for(let ch=0;ch<b.numberOfChannels;ch++){const d=b.getChannelData(ch);for(let j=a;j<e;j+=16){q+=d[j]*d[j];c++}}v.push(20*Math.log10(Math.sqrt(q/Math.max(1,c))+1e-6))}
      const top=[...v].sort((a,b)=>a-b)[Math.floor(.95*(n-1))];return{vox:VOX.test(t.name),p:v.map(x=>Math.max(0,Math.min(1,(x-top+30)/30)))}});
    P=H.map((_,i)=>L.map(l=>l.p[i]));const V=L.filter(l=>l.vox);if(V.length)vox=H.map((_,i)=>Math.max(...V.map(l=>l.p[i])))}
  return sections({H,E,P,loud,vox}).map((g,i)=>({name:g.name,start:i===0?0:offset+g.bar*bar}))}

/* ---------- sections from a guide track ---------- */
const NUM={one:1,two:2,to:2,three:3,four:4,five:5,six:6};
// What the guide can say. The small offline speech model doesn't know "outro"; it hears "how true" or "ow true".
const SAID=[['pre chorus','Pre-Chorus'],['post chorus','Post-Chorus'],['intro','Intro'],['verse','Verse'],['chorus','Chorus'],['bridge','Bridge'],['tag','Tag'],['how true','Outro'],['ow true','Outro'],['our true','Outro'],
  ['ending','Ending'],['interlude','Interlude'],['instrumental','Instrumental'],['turn around','Turnaround'],['turnaround','Turnaround'],['vamp','Vamp'],['refrain','Refrain'],['solo','Solo'],['channel','Channel'],['breakdown','Breakdown'],['break down','Breakdown']];
const WEAK=new Set(['Breakdown','Solo']); // also said as directions to the band in the middle of a part
const GRAMMAR=[...SAID.map(x=>x[0]),'one','two','three','four','five','six','build','all in','hits','hold','drums','drums in','softly','full band','last time','big','down','half time','repeat','key change','[unk]'];

// words: [{ word, start }] in seconds. Joins them into the cues and the counted numbers.
function readGuide(words){
  const w=words.filter(x=>x&&x.word&&x.word!=='[unk]').map(x=>({word:x.word.toLowerCase(),start:+x.start})),cues=[],nums=[];
  for(let i=0;i<w.length;i++){const two=w[i+1]&&w[i+1].start-w[i].start<1.2?w[i].word+' '+w[i+1].word:'',m=SAID.find(x=>x[0]===two)||SAID.find(x=>x[0]===w[i].word);
    if(m){cues.push({name:m[1],t:w[i].start});if(m[0]===two&&two.includes(' '))i++}
    else if(NUM[w[i].word])nums.push({n:NUM[w[i].word],t:w[i].start})}
  return{cues,nums}}

/* The guide says where the bars are: "2, 3, 4" are counted on beats 2, 3 and 4, and a part's name is said on beat 1.
   The music can fool the beat finder by half a beat (syncopated songs do), so the guide wins, and the music only
   sharpens it. Returns { beats, offset } or null if the guide says too little. */
function gridFromGuide(words,bpm,offset,beats){
  const{nums,cues}=readGuide(words),per=60/bpm,runs=[];let run=[];
  for(const x of nums){const p=run[run.length-1];if(p&&x.n===p.n+1&&Math.abs(x.t-p.t-per)<per*.3)run.push(x);else{if(run.length)runs.push(run);run=[x]}}if(run.length)runs.push(run);
  const good=runs.filter(r=>r.length>1&&r[0].n<=2),tops=good.map(r=>r[r.length-1].n),four=tops.filter(n=>n===4).length,three=tops.filter(n=>n===3).length;
  const M=good.length<3?beats||0:four>=good.length*.3?4:three>=good.length*.6?3:beats||0;if(!M)return null;
  const bar=M*per,agree=ts=>{let c=0,s=0;for(const t of ts){c+=Math.cos(2*Math.PI*t/bar);s+=Math.sin(2*Math.PI*t/bar)}
    return ts.length&&Math.hypot(c,s)/ts.length>.75?((Math.atan2(s,c)/(2*Math.PI)*bar)%bar+bar)%bar:null};
  let one=good.length>=3?agree(good.flatMap(r=>r.filter(x=>x.n<=M).map(x=>x.t-(x.n-1)*per))):null;
  if(one===null&&cues.length>=4)one=agree(cues.filter(c=>!WEAK.has(c.name)).map(c=>c.t));
  if(one===null)return null;
  const half=per/2,o=offset+Math.round((one-offset)/half)*half,at=((o%bar)+bar)%bar;return{beats:M,offset:bar-at<.06?0:at}}

// Returns [{ name, start }], or [] when the track doesn't name enough sections to go by.
function fromGuide(words,bpm,beats,offset,dur){
  const bar=beats*60/bpm,per=60/bpm,{cues,nums}=readGuide(words),at=new Map();
  const saidAt=(n,t)=>nums.some(x=>x.n===n&&Math.abs(x.t-t)<per*.35);
  for(const c of cues){const b=Math.floor((c.t-offset)/bar+.12);
    // the name is said in the bar before the part, or two bars before when a full "1, 2, 3, 4" comes in between
    const next=offset+(b+1)*bar,start=saidAt(1,next)&&saidAt(2,next+per)?b+2:b+1;
    // "Verse 2", unless the number is the count ("Verse, 2, 3, 4")
    const num=nums.find(x=>x.t>c.t&&x.t-c.t<1.3&&x.n>=1&&x.n<=6),step=num&&(num.t-c.t)/per,count=num&&(Math.abs(step-(num.n-1))<.2||nums.some(x=>x.n===num.n+1&&Math.abs(x.t-num.t-per)<per*.25));
    const name=c.name+(num&&!count&&/^(Verse|Chorus|Bridge)$/.test(c.name)?' '+num.n:'');
    const had=at.get(start);if(!had||(WEAK.has(had)&&!WEAK.has(c.name)))at.set(start,name)}
  // "Breakdown" right after another name tells the band how to play that part; it isn't a part of its own
  for(const[b,name]of[...at])if(WEAK.has(name)&&[...at].some(([o,x])=>!WEAK.has(x)&&Math.abs(o-b)<=2))at.delete(b);
  const out=[...at].filter(([b])=>b>0&&offset+b*bar<dur-.5).sort((a,b)=>a[0]-b[0]);
  if(out.length<3||new Set(out.map(x=>x[1].replace(/ \d$/,''))).size<2)return[];
  const list=[{name:'Intro',start:0},...out.map(([b,name])=>({name,start:offset+b*bar}))];
  if(list[1].name==='Intro'&&out[0][0]<=2)list.splice(1,1); // the count-in and the intro
  return list}

const guideTrack=tracks=>tracks.length>1?tracks.find(t=>/guide|cue/i.test(t.name)&&!/click/i.test(t.name))||null:null;

/* The guide is silent most of the time, so only the talking is sent to the speech model. x: 16 kHz mono.
   Returns { audio, map(t) }: the talking, joined up, and where each moment of it was in the song. */
function talking(x,sr){
  const H=Math.round(sr*.02),n=Math.floor(x.length/H),e=new Float32Array(n);let top=0;
  for(let i=0;i<n;i++){let s=0;for(let j=i*H;j<(i+1)*H;j++)s+=x[j]*x[j];e[i]=Math.sqrt(s/H);if(e[i]>top)top=e[i]}
  const spans=[],pad=Math.round(.25/.02),gap=Math.round(.7/.02);
  for(let i=0;i<n;i++)if(e[i]>top*.05&&e[i]>1e-4){const p=spans[spans.length-1];if(p&&i-p[1]<=gap)p[1]=i;else spans.push([i,i])}
  const parts=spans.filter(s=>s[1]-s[0]>=4).map(([a,b])=>[Math.max(0,a-pad)*H,Math.min(n,b+1+pad)*H]);
  const quiet=Math.round(sr*.5),total=parts.reduce((s,[a,b])=>s+b-a+quiet,0),audio=new Float32Array(total),marks=[];let o=0;
  const g=top?.7/Math.min(1,top*3):1;
  for(const[a,b]of parts){marks.push([o/sr,a/sr]);for(let i=a;i<b;i++)audio[o+i-a]=Math.max(-1,Math.min(1,x[i]*g));o+=b-a+quiet}
  return{audio,map(t){let m=marks[0]||[0,0];for(const k of marks)if(k[0]<=t+1e-6)m=k;return m[1]+t-m[0]}}}

const api={LISTENER,sections,suggest,readGuide,gridFromGuide,fromGuide,guideTrack,talking,GRAMMAR};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.CueDetect=api;
})(typeof window!=='undefined'?window:globalThis);
