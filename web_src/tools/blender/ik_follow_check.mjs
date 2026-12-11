// 試作の確認: Blender でコントローラーを動かした .blend の姿勢をテイクにして元のリグに当てると、IK が追従するか。
//   node web_src/tools/blender/ik_follow_check.mjs scene.json edited.pose.json コントローラー 手先のジョイント IKハンドル
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { roundtrip } from './roundtrip_check.mjs';
const scene=JSON.parse(readFileSync(process.argv[2])), pose=JSON.parse(readFileSync(process.argv[3]));
const r=await roundtrip(scene,pose);
const ix=(n)=>scene.nodes.findIndex(x=>x.name===n);
const [ctl,end,ik]=[ix(process.argv[4]),ix(process.argv[5]),ix(process.argv[6])];
const pos=(W,fi,i)=>new Vector3().setFromMatrixPosition(W[fi][i]);
for (const fi of [0,12,24,36,47].filter(f=>f<pose.frames.length)) {
  console.log(`f${pose.frames[fi]} ctrl移動量(Maya→Blender編集後) ${pos(r.W0,fi,ctl).distanceTo(pos(r.Wb,fi,ctl)).toFixed(3)} | 戻したリグ: ctrlのずれ ${pos(r.W2,fi,ctl).distanceTo(pos(r.Wb,fi,ctl)).toExponential(1)}・手先の移動 ${pos(r.W0,fi,end).distanceTo(pos(r.W2,fi,end)).toFixed(3)}・手先とIKハンドルの距離 元 ${pos(r.W0,fi,end).distanceTo(pos(r.W0,fi,ik)).toFixed(3)} → ${pos(r.W2,fi,end).distanceTo(pos(r.W2,fi,ik)).toFixed(3)}`);
}
