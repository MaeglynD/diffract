import * as THREE from 'three';
import {arrowFragment, overlayOcclusion} from './render-shaders.js';
import {vectorSample} from './vector-samples.js';

// Project the *actual* endpoints first. Only the stroke, arrowhead and origin
// marker are sized in screen pixels, so orbiting the camera still foreshortens
// the field and E and cB retain their shared length scale.
const glyphVertex = `
attribute vec3 origin, fieldReal, fieldImag, rightReal, rightImag, interference;
attribute float envelope;
uniform vec2 viewportSize, viewportOrigin;
uniform float timePhase, gain, slitPhase, auxiliaryMix, pixelRatio, incidentLength;
uniform bool readable, linearMix;
varying vec2 anchorPixel, direction;
varying float span, endOn, toward, strength, visibility;

void main(){
 float c = linearMix ? auxiliaryMix : cos(slitPhase) - 1.;
 float s = linearMix ? 0. : sin(slitPhase);
 vec3 re = fieldReal + c * rightReal - s * rightImag;
 vec3 im = fieldImag + s * rightReal + c * rightImag;
 float power = envelope * envelope + (c*c + s*s) * interference.x
             + 2. * dot(vec2(c,s), interference.yz);
 float phase = 6.28318530718 * origin.x - timePhase;
 vec3 field = re * cos(phase) - im * sin(phase);
 if(readable) field /= max(.04, sqrt(max(0., power)));

 vec4 base = modelViewMatrix * vec4(origin, 1.);
 vec3 vector = mat3(modelViewMatrix) * field * gain;
 vec4 start = projectionMatrix * base;
 vec4 tip = projectionMatrix * (base + vec4(vector, 0.));
 if(min(start.w, tip.w) < .1){
  gl_Position = vec4(2., 2., 2., 1.);
  return;
 }
 vec2 pixelScale = .5 * viewportSize / pixelRatio;
 vec2 startNdc = start.xy / start.w;
 vec2 delta = (tip.xy / tip.w - startNdc) * pixelScale;
 span = length(delta);
 direction = span > .0001 ? delta / span : vec2(1.,0.);
 anchorPixel = (startNdc + 1.) * pixelScale + viewportOrigin / pixelRatio;
 float broadside = length(vector) * projectionMatrix[1][1] * pixelScale.y / start.w;
 toward = dot(vector, -normalize(base.xyz)) / max(length(vector), .000001);
 endOn = smoothstep(.93, .985, abs(toward)) * (1. - smoothstep(2., 5., span))
       * smoothstep(2., 5., broadside);
 strength = smoothstep(.18, 2.2, broadside);
 visibility = origin.x < 0. ? (incidentLength > 0. ? .70 : 0.) : 1.;

 // Each end of the billboard retains the depth of its corresponding endpoint.
 vec2 across = vec2(-direction.y, direction.x);
 vec4 clip = mix(start, tip, position.x);
 vec2 padding = direction * (2. * position.x - 1.) + across * position.y;
 clip.xy += padding * 6. / pixelScale * clip.w;
 gl_Position = clip;
}`;

const glyphFragment = `
${overlayOcclusion}
uniform vec3 color;
uniform bool magnetic, focused;
uniform float daylightMix, opacity, pixelRatio;
varying vec2 anchorPixel, direction;
varying float span, endOn, toward, strength, visibility;

float segmentDistance(vec2 p, vec2 a, vec2 b){
 vec2 ab = b - a;
 return length(p - a - ab * clamp(dot(p-a,ab)/max(dot(ab,ab),.00001), 0., 1.));
}
float coverage(float distance){return 1. - smoothstep(-.65/pixelRatio,.65/pixelRatio,distance);}
void main(){
 vec2 offset = gl_FragCoord.xy / pixelRatio - anchorPixel;
 vec2 p = vec2(dot(offset, direction), dot(offset, vec2(-direction.y,direction.x)));
 float weight = focused ? 1.22 : 1.;
 float head = min(span * .58, 5.8 * weight);
 float halfHead = head * .48;
 float shaftEnd = magnetic ? span : span-head*.5;
 float shaft = segmentDistance(p, vec2(0.), vec2(shaftEnd,0.))
             - min(.82 * weight, span * .12);
 float headEdge = magnetic
  ? segmentDistance(vec2(p.x,abs(p.y)),vec2(span-head,halfHead),vec2(span,0.)) - min(.72*weight,span*.10)
  : max(span-head-p.x, (abs(p.y) - (span-p.x)*.48) * .9015);
 float arrow = min(shaft,headEdge);

 // A significant vector projected end-on becomes a dot toward the viewer
 // or a cross away. A small field near a cycle zero just contracts to its tail.
 float r = length(offset), radius = 2.7 * weight;
 vec2 q = abs(offset);
 float crossMark = segmentDistance(q,vec2(0.),vec2(radius*.50))-.51;
 float symbol = min(abs(r-radius)-.55, toward > 0. ? r-.85 : crossMark);
 float ink = mix(coverage(arrow),coverage(symbol),endOn) * strength;
 float outer = mix(coverage(arrow-.72),coverage(symbol-.72),endOn) * strength;
 float tail = coverage(r-(focused?1.65:.9))*(1.-endOn);
 float tailOutline = coverage(r-(focused?2.45:1.45))*(1.-endOn);
 float alpha = max(outer,tailOutline) * visibility * opacity;
 if(alpha < .004) discard;
 vec3 outline = mix(vec3(.032,.048,.060),vec3(.94,.97,.99),daylightMix);
 vec3 paint = mix(outline, color*(1.-.56*daylightMix), ink/max(outer,.0001));
 vec3 neutral = mix(vec3(.80,.86,.89),vec3(.16,.20,.23),daylightMix);
 paint = mix(paint,neutral,tail*.80);
 gl_FragColor = vec4(paint,alpha*opticalVisibility());
}`;

const orbitVertex = `
uniform vec3 anchor, realPart, imagPart;
uniform float gain, sampleEnvelope;
uniform bool readable;
varying float shade,alpha;
void main(){
 float scale = readable ? gain/max(.04,sampleEnvelope) : gain;
 vec3 offset = (realPart*position.x + imagPart*position.y) * scale;
 gl_Position = projectionMatrix*modelViewMatrix*vec4(anchor+offset,1.);
 shade = 1.; alpha = .56;
}`;

// A locator is an annotation at the sampled position, so it remains visible
// even when both fields vanish or the selected point lies inside an optic.
function makeProbeLocator(common){
 const uniforms={anchor:{value:new THREE.Vector3()},pixelRatio:common.pixelRatio,viewportSize:common.viewportSize,daylightMix:common.daylightMix};
 const vertexShader=`
  uniform vec3 anchor;uniform vec2 viewportSize;uniform float pixelRatio;
  varying vec2 localPixel;
  void main(){
   localPixel=position.xy*10.;
   vec4 clip=projectionMatrix*modelViewMatrix*vec4(anchor,1.);
   clip.xy+=localPixel*(2.*pixelRatio/viewportSize)*clip.w;
   gl_Position=clip;
  }`;
 const fragmentShader=`
  uniform float daylightMix,pixelRatio;varying vec2 localPixel;
  void main(){
   vec2 q=abs(localPixel),rest=q-clamp(q,4.2,7.6);
   float d=min(length(vec2(rest.x,q.y-7.6)),length(vec2(q.x-7.6,rest.y)));
   float aa=.58/pixelRatio,ink=1.-smoothstep(.6-aa,.6+aa,d);
   float outer=1.-smoothstep(1.32-aa,1.32+aa,d);
   if(outer<.004)discard;
   vec3 bright=vec3(.91,.95,.97),dark=vec3(.06,.10,.12);
   vec3 stroke=mix(bright,dark,daylightMix),halo=mix(dark,bright,daylightMix);
   gl_FragColor=vec4(mix(halo,stroke,ink/outer),.94*outer);
  }`;
 const mesh=new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({uniforms,vertexShader,fragmentShader,transparent:true,depthTest:false,depthWrite:false}));
 mesh.frustumCulled=false;
 mesh.layers.set(2);
 mesh.renderOrder=6;
 mesh.visible=false;
 return mesh;
}

// Each eligible origin competes for one pixel. Quarter-pixel distance bands
// give visually coincident anchors a stable front-to-back tie break.
function makePicker(common,sceneDepth){
 const uniforms={...common,sceneDepth,cursor:{value:new THREE.Vector2()},radius:{value:6}};
 const vertexShader=`
  in vec3 origin;uniform vec2 viewportSize,cursor;uniform float pixelRatio,radius,incidentLength;
  out vec3 projected;flat out int sampleId;
  void main(){
   vec4 clip=projectionMatrix*modelViewMatrix*vec4(origin+position,1.);
   projected=clip.xyz/clip.w*.5+.5;
   float d=length((projected.xy-cursor)*viewportSize/pixelRatio);
   bool valid=clip.w>0.&&all(greaterThanEqual(projected,vec3(0.)))&&all(lessThanEqual(projected,vec3(1.)))&&d<=radius&&(origin.x>=0.||incidentLength>0.);
   float rank=(floor(d*4.)+projected.z)/(4.*radius+1.);
   gl_Position=valid?vec4(0.,0.,2.*rank-1.,1.):vec4(3.,3.,3.,1.);
   gl_PointSize=1.;sampleId=gl_InstanceID+1;
  }`;
 const fragmentShader=`
  ${overlayOcclusion}
  uniform sampler2D sceneDepth;in vec3 projected;flat in int sampleId;out vec4 result;
  void main(){
   if(projected.z>texture(sceneDepth,projected.xy).r+.0000001||opticalVisibilityAt(projected.xy,projected.z)<.04)discard;
   result=vec4(float(sampleId&255),float((sampleId>>8)&255),float(sampleId>>16),255.)/255.;
  }`;
 const geometry=new THREE.InstancedBufferGeometry();
 geometry.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0],3));
 const points=new THREE.Points(geometry,new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,uniforms,vertexShader,fragmentShader,blending:THREE.NoBlending}));
 points.frustumCulled=false;points.layers.enableAll();
 const scene=new THREE.Scene();scene.add(points);
 return {geometry,uniforms,scene,target:new THREE.WebGLRenderTarget(1,1),pixel:new Uint8Array(4)};
}

const vectorAttributes = ['origin','fieldReal','fieldImag','rightReal','rightImag','interference'];
const zero = [0,0,0];
function glyphGeometry(capacity){
 const geometry = new THREE.InstancedBufferGeometry();
 geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,-1,0, 1,-1,0, 1,1,0, 0,1,0],3));
 geometry.setIndex([0,1,2,0,2,3]);
 for(const name of [...vectorAttributes,'envelope']){
  const size = name === 'envelope' ? 1 : 3;
  geometry.setAttribute(name,new THREE.InstancedBufferAttribute(new Float32Array(capacity*size),size).setUsage(THREE.DynamicDrawUsage));
 }
 geometry.instanceCount = 0;
 return geometry;
}

function writeSamples(mesh,samples,re,im){
 const capacity=mesh.geometry.attributes.envelope.count;
 if(capacity < samples.length){
  mesh.geometry.dispose();
  mesh.geometry = glyphGeometry(Math.max(capacity*2,samples.length));
 }
 const attr = mesh.geometry.attributes;
 for(let i=0;i<samples.length;i++){
  const sample = samples[i], at = i*3;
  attr.origin.array.set(sample.origin,at);
  attr.fieldReal.array.set(sample[re],at);
  attr.fieldImag.array.set(sample[im],at);
  attr.rightReal.array.set(sample.right?.[re] || zero,at);
  attr.rightImag.array.set(sample.right?.[im] || zero,at);
  attr.interference.array.set(sample.interference || zero,at);
  attr.envelope.array[i] = sample.envelope;
 }
 for(const attribute of Object.values(attr)){
  if(!attribute.isInstancedBufferAttribute) continue;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0,samples.length*attribute.itemSize);
  attribute.needsUpdate = true;
 }
 mesh.geometry.instanceCount = samples.length;
}

export class FieldGlyphs extends THREE.Group {
 constructor(sceneUniforms,pixelRatio){
  super();
  this.fields=[];
  this.gain={value:1};
  this.readable={value:true};
  const common={gain:this.gain,readable:this.readable,pixelRatio:{value:pixelRatio}};
  for(const key of ['timePhase','slitPhase','linearMix','auxiliaryMix','daylightMix','incidentLength','elementDepth','elementColor','guideDepth','guideColor','viewportSize','viewportOrigin','showMask','showGuide']) common[key]=sceneUniforms[key];
  this.locator=makeProbeLocator(common);
  this.add(this.locator);
  this.picker=makePicker(common,sceneUniforms.sceneDepth);
  const circle=new THREE.BufferGeometry().setFromPoints(Array.from({length:96},(_,i)=>{
   const t=i*2*Math.PI/96;
   return new THREE.Vector3(Math.cos(t),Math.sin(t),0);
  }));
  for(const magnetic of [false,true]){
   const color={value:new THREE.Color()};
   const makeArrow=focused=>{
    const uniforms={...common,color,magnetic:{value:magnetic},focused:{value:focused},opacity:{value:focused?1:.94}};
    const mesh=new THREE.Mesh(glyphGeometry(focused?1:128),new THREE.ShaderMaterial({uniforms,vertexShader:glyphVertex,fragmentShader:glyphFragment,transparent:true,depthWrite:false}));
    mesh.frustumCulled=false;
    mesh.layers.set(2);
    mesh.renderOrder=focused?5:2;
    return mesh;
   };
   const map=makeArrow(false), probe=makeArrow(true);
   const uniforms={...common,color,anchor:{value:new THREE.Vector3()},realPart:{value:new THREE.Vector3()},imagPart:{value:new THREE.Vector3()},sampleEnvelope:{value:1}};
   const path=new THREE.LineLoop(circle,new THREE.ShaderMaterial({uniforms,vertexShader:orbitVertex,fragmentShader:arrowFragment,transparent:true,depthWrite:false}));
   path.frustumCulled=false;
   path.layers.set(2);
   path.renderOrder=4;
   path.visible=probe.visible=false;
   this.add(map,probe,path);
   this.fields.push({map,probe,path,color,re:magnetic?'br':'er',im:magnetic?'bi':'ei',mode:magnetic?'magnetic':'electric'});
  }
 }
 setSamples(samples){
  for(const field of this.fields) writeSamples(field.map,samples,field.re,field.im);
  this.samples=samples;
  const geometry=this.picker.geometry,origin=this.fields[0].map.geometry.attributes.origin;
  if(geometry.attributes.origin!==origin){
   geometry.dispose();
   geometry.setAttribute('origin',origin);
  }
  geometry.instanceCount=samples.length;
 }
 pick(renderer,camera,u,v,radius){
  if(!this.samples?.length||!this.fields.some(f=>f.map.visible))return null;
  const p=this.picker,previous=renderer.getRenderTarget(),clear=renderer.getClearColor(new THREE.Color()),alpha=renderer.getClearAlpha();
  p.uniforms.cursor.value.set(u,v);p.uniforms.radius.value=radius;
  try{
   renderer.setRenderTarget(p.target);renderer.setClearColor(0,0);renderer.clear();
   renderer.render(p.scene,camera);
   renderer.readRenderTargetPixels(p.target,0,0,1,1,p.pixel);
  }finally{
   renderer.setRenderTarget(previous);renderer.setClearColor(clear,alpha);
  }
  return this.samples[(p.pixel[0]+p.pixel[1]*256+p.pixel[2]*65536)-1]||null;
 }
 setMode(mode){
  for(const field of this.fields) field.map.visible=mode==='both'||mode===field.mode;
 }
 setAppearance(options,colors){
  this.gain.value=options.gain;
  this.readable.value=options.vectorScale==='readable';
  this.fields.forEach((field,i)=>field.color.value.setHex(colors[i]).convertLinearToSRGB());
 }
 setProbeField(f,x,y,z){
  const sample=f&&vectorSample(f,x,y,z);
  this.locator.visible=!!sample;
  if(sample)this.locator.material.uniforms.anchor.value.fromArray(sample.origin);
  for(const {probe,path,re,im} of this.fields){
   probe.visible=path.visible=!!sample;
   if(!sample) continue;
   writeSamples(probe,[sample],re,im);
   const u=path.material.uniforms;
   u.anchor.value.fromArray(sample.origin);
   u.realPart.value.fromArray(sample[re]);
   u.imagPart.value.fromArray(sample[im]);
   u.sampleEnvelope.value=sample.envelope;
  }
 }
}
