import type { Registry } from './model.js';

export const sampleRegistry:Registry={
  id:'AcrossEras',
  people:[
    {id:'AncientXu',label:'徐澄',years:{first:1440,last:1504},labels:[
      {text:'徐馆员',years:{first:1460,last:1490}},{text:'守简',years:{first:1461,last:1490}},
    ]},
    {id:'ModernXu',label:'徐澄',years:{first:1965,last:2090},labels:[
      {text:'徐馆员',years:{first:2000,last:2090}},
    ]},
    {id:'Fei',label:'沈斐',years:{first:1450,last:1522},labels:[
      {text:'沈校书',years:{first:1471,last:1500}},
    ]},
    {id:'Lin',label:'林愿',years:{first:1972,last:2110},labels:[
      {text:'来访人林愿',years:{first:2000,last:2090}},
    ]},
  ],
  predicates:[
    {id:'restore',forms:['修复','修葺']},
    {id:'register',forms:['登记','记档']},
    {id:'depart',forms:['远行','离馆']},
    {id:'collect',forms:['收藏','收入']},
  ],
};
