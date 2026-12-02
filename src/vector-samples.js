import {sampleField} from './volume-data.js';

function squaredAmplitude(field) {
 let sum=0;
 for(const value of field)sum+=value*value;
 return sum;
}

// A proper rotation: physical (x,y,z) -> scene (z,y,-x).
// Apply the same rotation to E and cB so E × cB keeps its handedness.
export function vectorSample(f,x,y,z) {
 return {origin:[z,y,-x],er:[f[2],f[0],0],ei:[f[3],f[1],0],
  br:[f[8],f[6],-f[4]],bi:[f[9],f[7],-f[5]],z,envelope:Math.sqrt(.5*squaredAmplitude(f))};
}

function quantile(weights,q) {
 const total=weights.reduce((a,b)=>a+b,0);
 let sum=0;
 for(let i=0;i<weights.length;i++){
  sum+=weights[i];
  if(sum>=total*q)return i;
 }
 return weights.length-1;
}

function beamBounds(weights,extent,minHalf) {
 const coordinate=q=>(quantile(weights,q)/(weights.length-1)*2-1)*extent;
 const lo=coordinate(.035),hi=coordinate(.965),centre=(lo+hi)/2;
 const half=Math.max(minHalf,(hi-lo)*.55);
 return [Math.max(-extent,centre-half),Math.min(extent,centre+half)];
}

// The analytical volume generator stores two identical rows for fields
// that are invariant along y. The 3D spectral benches have many y rows.
function invariantAlongY(volume) {return volume.analytic&&volume.ny===2;}

export function prepareVectorBounds(volume) {
 if(volume.vectorBounds)return volume.vectorBounds;
 const bounds=[],f=new Float32Array(10),extent=volume.half*.86,scan=21,layers=32;
 const invariant=invariantAlongY(volume),rows=invariant?1:scan;
 const minHalf=volume.analytic ? .3 : 1.5;
 const start=Math.min(.37,volume.zMax*.02),end=volume.zMax-Math.min(1.5,volume.zMax*.025);
 for(let iz=0;iz<layers;iz++){
  const z=start+iz/(layers-1)*(end-start);
  const wx=new Float64Array(scan),wy=new Float64Array(scan),section=new Float64Array(scan);
  let peak=0,sectionPeak=0;
  for(let iy=0;iy<rows;iy++){
   const y=invariant?0:(iy/(scan-1)*2-1)*extent;
   for(let ix=0;ix<scan;ix++){
    const x=(ix/(scan-1)*2-1)*extent;
    const weight=squaredAmplitude(sampleField(volume,x,y,z,f));
    wx[ix]+=weight;wy[iy]+=weight;peak=Math.max(peak,weight);
    if(y===0){section[ix]=weight;sectionPeak=Math.max(sectionPeak,weight);}
   }
  }
  const [xmin,xmax]=beamBounds(wx,extent,minHalf);
  const [ymin,ymax]=invariant?[-volume.viewHeight*.7,volume.viewHeight*.7]:beamBounds(wy,extent,minHalf);
  const [sectionXmin,sectionXmax]=beamBounds(section,extent,minHalf);
  bounds.push({z,xmin,xmax,ymin,ymax,peak,sectionXmin,sectionXmax,sectionPeak});
 }
 return volume.vectorBounds=bounds;
}

function sampleCoordinates(min,max,n) {
 const step=(max-min)/(n-1);
 return Array.from({length:n},(_,i)=>{
  const value=min+step*i;
  return min<=0&&max>=0&&Math.abs(value)<=step*.18?0:value;
 });
}

// Full-volume callers retain the dense 3-D lattice. The section uses fewer
// longitudinal stations and places every origin on the physical y = 0 plane.
export function sampleVectorVolume(volume,density=5,auxiliary=null,layout='volume') {
 const samples=[],f=new Float32Array(10),r=new Float32Array(10);
 const n=Math.max(2,Math.round(density)),section=layout==='section';
 const invariant=invariantAlongY(volume)&&(!auxiliary||invariantAlongY(auxiliary));
 const bounds=prepareVectorBounds(volume),other=auxiliary&&prepareVectorBounds(auxiliary);
 const layers=section?Math.min(n*2+3,bounds.length):bounds.length;
 for(let row=0;row<layers;row++){
  const layer=Math.round(row*(bounds.length-1)/Math.max(1,layers-1));
  const b=bounds[layer],a=other?.[layer]||b,z=b.z;
  const xmin=section?Math.min(b.sectionXmin??b.xmin,a.sectionXmin??a.xmin):Math.min(b.xmin,a.xmin);
  const xmax=section?Math.max(b.sectionXmax??b.xmax,a.sectionXmax??a.xmax):Math.max(b.xmax,a.xmax);
  const ymin=section?0:Math.min(b.ymin,a.ymin),ymax=section?0:Math.max(b.ymax,a.ymax);
  const threshold=bound=>Math.max(1e-8,(section?(bound.sectionPeak??bound.peak):bound.peak)*.002);
  const minimum=threshold(b),auxMinimum=threshold(a);

  const add=(x,y,reuseColumn=false)=>{
   if(!reuseColumn){
    sampleField(volume,x,y,z,f);
    if(auxiliary)sampleField(auxiliary,x,y,z,r);
   }
   if(squaredAmplitude(f)<minimum&&(!auxiliary||squaredAmplitude(r)<auxMinimum))return;
   const sample=vectorSample(f,x,y,z);
   if(auxiliary){
    const right=vectorSample(r,x,y,z);
    let crossRe=0,crossIm=0;
    for(let c=0;c<10;c+=2){
     crossRe+=(f[c]*r[c]+f[c+1]*r[c+1])*.5;
     crossIm+=(f[c+1]*r[c]-f[c]*r[c+1])*.5;
    }
    sample.right=right;sample.interference=[right.envelope**2,crossRe,crossIm];
   }
   samples.push(sample);
  };

  const xs=sampleCoordinates(xmin,xmax,n),ys=section?[0]:sampleCoordinates(ymin,ymax,n);
  for(const x of xs)ys.forEach((y,index)=>add(x,y,invariant&&index>0));
  // Even and off-centre grids can miss a narrow axial focus entirely.
  if(xmin<=0&&xmax>=0&&ymin<=0&&ymax>=0&&!(xs.includes(0)&&ys.includes(0)))add(0,0);
 }
 return samples;
}

// Select an illuminated point in the same physical crop as the preview.
// The caller supplies the coherently mixed field for the current instrument.
export function chooseProbePoint(experiment,detectorZ,zoom,sample) {
 const {half,zMax,viewHeight,planPreview}=experiment;
 const width=half/zoom*.9,aspect=experiment.id==='sound-cell'?2.8:1;
 const height=planPreview?Math.min(width,zMax/2):Math.min(width/aspect,viewHeight??half);
 const mid=planPreview?zMax/2:0;
 const preferred=planPreview?Math.max(mid-height,Math.min(mid+height,detectorZ)):0;
 const point=(x,y)=>planPreview?{x,y:0,z:y}:{x,y};
 const out=new Float32Array(10);
 const weight=(x,y)=>{
  sample(x,planPreview?0:y,planPreview?y:detectorZ,out);
  return squaredAmplitude(out);
 };
 const centreWeight=weight(0,preferred);
 let best=centreWeight,bestX=0,bestY=preferred,bestDistance=0;
 for(let iy=-4;iy<=4;iy++)for(let ix=-4;ix<=4;ix++){
  const x=ix*width/4,y=mid+iy*height/4,w=weight(x,y);
  const distance=x*x+(y-preferred)**2;
  if(w>best||(w===best&&distance<bestDistance)){
   best=w;bestX=x;bestY=y;bestDistance=distance;
  }
 }
 // Stay on axis for ordinary bright centres; leave the axis for a node or
 // a weak background. The choice is independent of optical playback phase.
 return centreWeight>=best*.4?point(0,preferred):point(bestX,bestY);
}
