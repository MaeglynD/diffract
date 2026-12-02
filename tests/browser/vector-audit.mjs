import * as THREE from 'three';
import {FieldGlyphs} from '../../src/field-glyphs.js';
import {vectorSample} from '../../src/vector-samples.js';

const checks={};
function check(name,passed){checks[name]=passed;}
function depthTexture(bytes,width){
 const texture=new THREE.DataTexture(bytes,width,1);
 texture.needsUpdate=true;
 return texture;
}

function audit(renderer){
 const width=512,height=360,cx=width/2,cy=height/2,pixelRatio=2;
 const target=new THREE.WebGLRenderTarget(width,height);
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(36,width/height,.1,100);
 camera.position.z=7;camera.layers.set(2);
 const clear=depthTexture(new Uint8Array(4).fill(255),1),uniforms={};
 for(const key of ['sceneDepth','elementDepth','elementColor','guideDepth','guideColor'])uniforms[key]={value:clear};
 for(const key of ['timePhase','slitPhase','auxiliaryMix','linearMix','daylightMix','showMask','showGuide'])uniforms[key]={value:0};
 uniforms.incidentLength={value:10};uniforms.viewportSize={value:new THREE.Vector2(width,height)};uniforms.viewportOrigin={value:new THREE.Vector2()};
 const glyphs=new FieldGlyphs(uniforms,pixelRatio),colors=[0x70e7f5,0xf5c778];
 glyphs.setMode('both');scene.add(glyphs);
 const pixels=new Uint8Array(width*height*4);

 function readFrame(){
  renderer.setRenderTarget(target);renderer.render(scene,camera);
  renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
  const extent={up:0,down:0,right:0,magneticDiagonals:0};
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const offset=(x+y*width)*4,r=pixels[offset],g=pixels[offset+1],b=pixels[offset+2];
   const dx=x+.5-cx,dy=y+.5-cy;
   if(b>r+45&&g>145){extent.up=Math.max(extent.up,dy);extent.down=Math.max(extent.down,-dy);}
   if(r>b+30&&g>105){
    extent.right=Math.max(extent.right,dx);
    // Inside the common outer ring, these diagonals are lit only by the cross.
    if(Math.abs(dx)===2.5&&Math.abs(dy)===2.5)extent.magneticDiagonals++;
   }
  }
  return extent;
 }

 glyphs.setAppearance({gain:1,vectorScale:'physical'},colors);
 const wave=Float32Array.from([1,0,0,0,-1,0,0,0,0,0]);
 const origin=vectorSample(wave,0,0,0);
 glyphs.setSamples([origin]);
 const positive=readFrame();uniforms.timePhase.value=Math.PI;
 const negative=readFrame();
 check('Electric arrow reverses after half a cycle',positive.up>50&&positive.down<3&&negative.down>50&&negative.up<3);
 check('End-on magnetic field changes from a dot to a cross',positive.right>3&&positive.magneticDiagonals===0&&negative.magneticDiagonals===4);

 // Orthogonal broadside fields of strength 1 and 0.5 have a 2:1 projected length.
 uniforms.timePhase.value=0;
 glyphs.setSamples([vectorSample([1,0,0,0,0,0,0,0,.5,0],0,0,0)]);
 for(const vectorScale of ['physical','readable']){
  glyphs.setAppearance({gain:1,vectorScale},colors);
  const {up,right}=readFrame();
  check(`Shared E and cB scale (${vectorScale})`,Math.abs(up/right-2)<.12);
 }

 const nearby=vectorSample(wave,0,0,.05);
 glyphs.setSamples([origin,nearby]);
 const pick=()=>glyphs.pick(renderer,camera,.5,.5,6);
 check('Nearest visible origin is selected',pick()===origin);
 const depth=new Uint8Array(width*4).fill(255);
 depth.fill(0,0,(cx+1)*4); // The solid covers the centre, leaving its neighbour visible.
 const occluder=depthTexture(depth,width);
 uniforms.sceneDepth.value=occluder;
 check('Occluded origin yields to its visible neighbour',pick()===nearby);
 renderer.setRenderTarget(null);target.dispose();clear.dispose();occluder.dispose();
}

let renderer,passed=false,error;
try{
 renderer=new THREE.WebGLRenderer();
 audit(renderer);
 passed=Object.values(checks).every(Boolean);
}catch(e){error=e.stack;}
finally{renderer?.dispose();}
document.querySelector('#result').textContent=JSON.stringify({passed,checks,error},null,2);
document.body.dataset.passed=String(passed);
