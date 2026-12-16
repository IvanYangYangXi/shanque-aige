# @aige/mod-expedition · 0.1.0

API 1 · gameplay · economy.expedition。无依赖。输入为仓库、出勤临时账本、是否成功撤离。

```ts
import { settleCargo } from '@aige/mod-expedition';
const result = settleCargo({cash:0,ore:0,bag:[],kit:[['coat']]},
  {cash:23,ore:1,stash:['seal'],kills:1,stations:1,d:0}, true);
const storage = result.next; // 75 券，1 矿石，背包带回 seal
```

d 为难度索引 0～2，货币和计数为非负整数。成功按难度结算，失败清空每位队员的穿戴槽、保留原仓库。两者都会返回 exp。只复制容器，不深拷贝物品对象；调用方应原子替换仓库，按出勤 ID 避免重复提交。无落盘副作用。移除前结清出勤、删除引用；存档属于项目。
