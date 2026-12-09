import { describe, expect, test } from "bun:test";
import type { SegmentInput } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { sleep } from "../net/http";
import {
  cleanSegments,
  type NotesPlan,
  notesLength,
  notesOnly,
  notesPlan,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
  renderTranscript,
  textUnits,
  transcriptLines,
  withContiguousRanges,
  withShortTimes,
  writeNotes,
} from "./notes";

/** `count` segments spread evenly over `durationS` seconds, each with distinct text. */
function transcript(count: number, durationS: number): SegmentInput[] {
  const step = (durationS * 1000) / count;
  return Array.from({ length: count }, (_, i) => ({
    startMs: Math.round(i * step),
    endMs: Math.round((i + 1) * step),
    text: `第${i}句讲的是一个完全不同的主题编号${i * 7919}以及它的细节`,
  }));
}

/** The transcript as the notes model reads it (`transcriptLines`), rendered. */
const asSent = (segments: readonly SegmentInput[]): string =>
  renderTranscript(transcriptLines(cleanSegments(segments)));

/** The 5:35 interview behind SAMPLE_INTERVIEW: a line every 1.85 s, 11 units each, 1991 in all. */
const interview = (): SegmentInput[] =>
  Array.from({ length: 181 }, (_, i) => ({
    startMs: Math.round((i * 335_000) / 181),
    endMs: Math.round(((i + 1) * 335_000) / 181),
    text: "这一句讲的是补习和升学",
  }));

/** An English stand-in for the 2:38 tutorial behind SAMPLE_TUTORIAL: a line every 4.6 s, 561 units. */
const tutorial = (): SegmentInput[] =>
  Array.from({ length: 34 }, (_, i) => ({
    startMs: Math.round((i * 158_000) / 34),
    endMs: Math.round(((i + 1) * 158_000) / 34),
    text: `Line ${i} explains another separate idea number ${i * 7919} in plain words.`,
  }));

const TITLE = "小时候妈妈逼我上的补习班，后来都有用吗？ #成长 #教育";
const TUTORIAL_TITLE = "100 秒搞懂（agent 时代人人该懂的）Git";

/**
 * The notes the user approved for that interview, in the format that combines videotranscriber.ai's
 * look with ours (reports/笔记样稿 v3 北大学霸访谈.md): a title, the overview under it, sections with a
 * time range, two-level points, 总结.
 */
const SAMPLE_INTERVIEW = `# 补课从被安排到主动要求：一位北大学生的回忆
一位北大学生回忆小学时和「鸡娃」妈妈的关系：三年级她抵触兴趣班，妈妈赌气全撤；四五年级看到同学为考好初中报班，她第一次有了升学焦虑，主动要求补课，这回妈妈先问清需求再找班，她顺利考上。如今当年学的英语和民乐都在反哺她，母女关系也从「被掌控」变成了平等商量。

## 低年级：妈妈安排什么就学什么 [00:09 ~ 00:34]
妈妈除了报奥数、英语、语文，也重视画画、音乐这类兴趣班。她当时全都照去，因为年纪小还没有自己的主见，爸妈安排什么就做什么。

## 三年级下学期：想要放松，兴趣班被撤 [00:34 ~ 01:35]
- **起因是和同学对比**：同学放学常约她出去玩，妈妈总说「还有兴趣班」；看着别人的生活，她也想放学轻松、周末出去玩。
- **表现是消极应付**：兴趣班学得很水，常被老师骂，小学成绩也跟着下滑。
- **妈妈没有逼她，而是赌气撤班**：
  - 嫌报班费精力、费时间，天天接送还花钱。
  - 撂下一句「干脆都给你撤了，你自己潇洒去吧」，她就这样自由到了四五年级。

## 四五年级：第一次主动要求补课 [01:35 ~ 02:50]
- **触发点**：当地最好高中的附属初中要考试才能进，同学纷纷报班；她数学本就没天赋，成绩差距被拉开，离好学校越来越远。
- **第一次升学焦虑**：一方面看到同龄人在变，一方面看到了更好的学校，却发现自己没能力去争。
- **妈妈换了做法**：
  - 没有直接找老师，先细问她弱科是哪门、数学是几何差还是代数差、想上大班还是小班。
  - 征求完意见才定下辅导班，主要补奥数和英语。
  - 她后来顺利考上了这所初中。

## 长大以后：当年学的都在反哺 [02:50 ~ 03:35]
- **英语**：数学、语文更多是应付考试，英语却帮了她很大忙，现在才觉得当年的补习「真的挺有用」。
- **音乐**：小时候学琵琶和中阮，觉得民乐没意思；现在学吉他上手很快，玩得很开心。她说想到这些挺感动。

## 回头看：观念从哪来，妈妈变在哪 [03:35 ~ 05:35]
- **孩子的观念多来自同龄人**：她认为孩子小时候没有主见，观念转变主要来自和同龄人的对比；主持人补充说，小孩很容易受环境影响。
- **主持人认为妈妈是对的**：
  - 妈妈并没给太大压力，是她受同学影响才起冲突、成绩下滑。
  - 她自评「比较要强、有点自命不凡」，了解到升学机会后观念就转回来了。
- **妈妈为什么提前规划**：和很多家长一样，希望孩子成绩好；加上自己学历尚可，对这方面更上心。
- **从掌控到平等**：以前规划权牢牢握在妈妈手里；四五六年级后变成她提需求，妈妈倾听、给建议，商量出方案，再由妈妈去对接资源。

## 总结
- 同样是补课，被安排时她消极应付，自己想要时主动争取；转变来自她自己看到的差距和机会，而不是妈妈的要求。
- 妈妈第二次的做法更有效：先问清孩子要什么，再用大人的资源去帮她。
- 小时候学的东西未必当时见效，英语和民乐都是多年后才显出价值。`;

/** The notes the user approved for the tutorial, in the same format (reports/笔记样稿 v3 100秒Git教程.md). */
const SAMPLE_TUTORIAL = `# Git 心智模型：快照、分支与代理协作
用 100 秒给常用 Claude Code、Codex 的人建立 Git 的心智模型：改动要经过「工作区 → 暂存区 → 提交」三处才进入历史，分支只是指向提交的指针，每份克隆都有完整历史。到了 AI 代理时代，Git 就是给代理兜底的安全网。

## Git 是什么 [00:01 ~ 00:33]
分布式版本控制系统，会记住项目的每一个快照。Linus Torvalds 在 2005 年为管理 Linux 代码写了它，如今超过 90% 的开发者在用。

## 一次改动怎么进入历史 [00:33 ~ 01:30]
- **仓库**：\`git init\` 会生成一个隐藏的 \`.git\` 文件夹，项目的全部历史都在里面。
- **改动经过三个位置**：
  - 在工作区修改；
  - \`git add\` 把改动放进暂存区，相当于下一个快照的草稿；
  - \`git commit\` 把这个快照封存进历史。
- **提交里有什么**：
  - 项目状态、说明、作者，以及指向上一个提交的链接，整体用唯一的哈希命名。
  - 提交连起来就是时间线：用 \`git log\` 看历史，用 \`git diff\` 比较任意两点。

## 分支与合并 [01:30 ~ 02:02]
- **分支就是指针**：
  - 分支只是指向某个提交的轻量指针，HEAD 标出你当前所在的位置。
  - 在分支上提交时 main 原地不动，所以有风险的尝试都放在分支上做。
- **合并与冲突**：实验成功后用 \`git merge\` 合回来；如果两边改了同一行，Git 会暂停、标出冲突，由你决定留哪边。
- **分布式**：每份克隆都带着完整历史；\`git push\` 把提交推到 GitHub 这样的远端，\`git pull\` 把队友的改动拉下来。

## 给 AI 代理用 Git 的四条做法 [02:02 ~ 02:38]
1. 每个代理一个独立分支或工作树，让它们并行干活。
2. 早提交，把提交当检查点。
3. 合并前先读 diff。
4. 代理跑偏了，用 \`git revert\` 撤销它的改动，或者直接删掉那个分支。`;

/** Notes in the previous shape: a time after every bullet and none on a section heading. */
const OLD_FORMAT = [
  "## 一句话总结",
  "妈妈早年硬安排的补习和乐器后来都派上了用场；但她真正主动去学，是看到同学报班、想考名校初中之后。",
  "",
  "## 要点",
  "- **硬塞的班会被应付**：三年级下她嫌班太多、羡慕同学去玩，学得敷衍，成绩下滑 [00:34]",
  "- **转折来自同龄人**：同学为考名校附属初中纷纷报班，她第一次有了升学焦虑，主动要求补课 [01:35]",
  "- **早年学的都反哺了她**：英语帮助最大；学过琵琶、中阮，现在学吉他上手很快 [03:04]",
  "",
  "## 经过",
  "- **三年级下：抵触、撤班** [00:34]",
  "  - 妈妈觉得费钱费时，赌气把班都撤了 [01:17]",
  "- **回头看** [02:50]",
  "  - 妈妈从「规划权抓在自己手里」，变成「她提需求、妈妈对接资源」 [05:06]",
].join("\n");

/**
 * The first real notes for that interview (qwen3.8-flash, 10-01): seven sections, each one long
 * paragraph retelling the speaker in order, and an overview going through every stage.
 */
const REAL_RETELLING = `## 概览
讲者回忆小学时妈妈安排奥数、英语、语文和画画、音乐等兴趣班，自己起初听话去上，三年级因羡慕同学放学和周末出去玩而懈怠，成绩下降；妈妈赌气撤班后，她在四五年级看到同学为考当地最好高中附属民办初中纷纷报班，第一次产生升学焦虑并主动要求补课。妈妈先详细询问弱项和班型再定辅导班，她顺利考上那所初中。长大以后，她发现早期英语和琵琶、中阮基础反哺了现在弹吉他和玩音乐，也理解妈妈从替她规划转向平等沟通。

## 小学一二三年级：妈妈报班，自己听话去上 [00:06]
成绩有过波动，最早出现在小学。一二三年级时，妈妈比较“鸡娃”，喜欢给她报各种兴趣班，除了奥数、英语、语文这类常规学科类，也重视画画、音乐等文化类兴趣班。她一开始很听话，兴趣班什么都会去，因为人在比较小的时候还没有太多自己的中心思想，更多是爸妈安排什么就做什么。

## 三年级下半学期：羡慕同学放松，兴趣班开始学水 [00:34]
到三年级下半学期，她感觉和妈妈的关系相对紧张。兴趣班太多，身边同学经常出去玩，放学以后邀请她去什么地方，妈妈都说“还有兴趣班呢，没办法去”。她通过观察同学的生活状态，开始想要一个放松的生活：放学以后轻松，周末也出去玩。最开始的表现在兴趣班不那么用功，学得比较水，经常被老师骂，平常小学成绩也相对下降。

## 妈妈赌气撤班，换来一段自由时间 [01:10]
妈妈没有严苛要求“必须继续努力学习、不要懈怠”，而是带着一点赌气说：报班浪费精力、时间，天天接送还要花钱，干脆不报了，都撤了，让她自己潇洒去。之后她确实相对自由了一段时间，大概到四五年级。

## 四五年级：第一次升学焦虑，主动要求报班 [01:35]
自由期间，她发现身边很多同学开始报班，原因是当地最好高中的附属民办初中需要从小学升入参加考试。她自认数学不咋地、没什么天赋，观察到与同学成绩拉开差距，也离好学校机会越来越远，第一次萌生升学焦虑和对学业的思考。她觉得有两方面：一方面看到同龄人的变化，另一方面看到新机会和更好学校，但自己似乎没有能力去追逐。于是她主动跟妈妈提出想报对应班，因为想考这所初中。

## 报班前：妈妈先问清弱项和班型 [02:24]
妈妈没有直接听完就找老师，而是详细询问：弱势科目有哪些，数学是几何差还是代数差，想上大班还是小班等。在多多征询意见后，最终敲定辅导班。后面她比较顺利考上了那所初中。

## 长大回想：英语和琵琶中阮反哺现在的音乐 [02:59]
现在回想，数学、语文、英语这些可能只是在应试教育期间有用，但英语帮助很大。音乐和画画方面，她以前学弦拨乐器，琵琶和中阮，当时觉得民族乐器没什么意思；现在发现弹吉他上手很快，玩音乐也很开心。很久以前的一些事情反过来反哺了自己，让她挺感动。

## 妈妈的变化：从牢牢掌控规划到平等沟通 [04:48]
讲者认为妈妈一开始跟很多家长一样，希望孩子成绩好，加上自己学历尚可，所以关注提前规划。等她四五年级重新主动提出想报奥数班时，妈妈状态和之前不一样：以前把规划权利牢牢抓在自己手里，四五六年级关系变得平等，以前有被掌控的感觉，现在是她提出需求，妈妈倾听、建议，多多沟通后给出完善方案；她给需求，妈妈作为成年人帮忙对接资源。

## 结论
- 自主性的出现，是把外部安排变成内在需求的转折点：讲者先因同龄人和升学机会主动提出补课，才换来妈妈从掌控到协商的沟通方式。
- 早期学习的作用可能延迟显现：应试技能在升学时兑现，艺术基础在多年后的兴趣迁移中兑现。
- 环境比较既可能削弱学习动力，也可能重新点燃目标：三年级羡慕同学放松导致懈怠，四五年级看到同学报班和升学机会后又主动补课。`;

/**
 * The second real notes (after the tightening): the plan's shape, but 「对话里确认」「对话里提到」
 * after two bold labels, plus a motive and a misused word the gate cannot see (「故意学水」「中心思想」).
 */
const REAL_TELLING = `## 概览
讲述者小学时被动接受妈妈安排的大量兴趣班，三年级因羡慕同学放松而抵触，成绩下滑。撤班后她看到升学考试与同龄人差距，第一次主动要求补课，妈妈转为细致征询后对接资源，最终考入目标初中。多年后她发现英语、音乐等积累都反哺成长。

## 小学一二三年级：妈妈报满兴趣班，她照单全收 [00:10]
妈妈比较“鸡娃”，除奥数、英语、语文等常规学科类，还重视画画、音乐等文化类兴趣班。讲述者当时没有太多自己的中心思想，爸妈安排什么就去做什么，所以一开始都很听话。

## 三年级下半学期：羡慕同学放松，故意学水 [00:34]
她发现兴趣班太多，身边同学放学可以出去玩，周末也有空，自己却常被妈妈以“还有兴趣班”拒绝。为了获得放松生活，她开始在兴趣班不用功、学得比较水，常被老师批评，小学成绩也相对下降。

## 妈妈赌气撤班后，四五年级第一次主动要求补课 [01:10]
- **妈妈没有硬压**：她没有要求必须继续努力学习，反而带着赌气说报班浪费精力、时间和钱，干脆撤班，让她自己潇洒。
- **自由后看到差距**：到四五年级，身边同学开始报班，因为当地最好高中的附属民办初中需要考试才能升入；她数学没什么天赋，成绩被拉开，离好学校机会越来越远。
- **主动提出需求**：她第一次产生升学焦虑，主动要求报对应辅导班。妈妈没有直接找老师，而是详细询问弱势科目、数学是几何还是代数、想上大班还是小班，征询意见后才敲定方案，后来顺利考上初中。

## 长大回想：英语和音乐反哺成长 [02:50]
- **小时候不理解**：对话里确认，妈妈一开始做了很好的规划，那段时间她一直向上，兴趣班帮助很大；但她当时不理解妈妈为什么报这么多兴趣班，现在回想，妈妈的方式是对的，并不是单纯增加压力。
- **学科和兴趣都反哺**：数学、语文、英语这些补习可能只在应试教育期间有用，但英语帮助很大；以前学琵琶、中阮等弦拨乐器，当时觉得民族乐器没意思，现在弹吉他上手很快，玩音乐很开心。她觉得这些早年积累现在反过来反哺自己，挺感动。
- **观念转变来自同龄人对比**：对话里提到，小孩子容易受环境影响；她先因同学的生活状态和妈妈冲突导致下滑，又因看到同学报班和升学机会而转变。她承认自己比较要强，小学时就有自命不凡的感觉，觉得自己应该上比较好的初中、大学。

## 四年级以后重新报班：妈妈从掌控转向平等 [04:32]
- **重新报班内容**：四年级以后，她主要重新学奥数、英语，这两门帮助很大。
- **妈妈起初的规划动机**：妈妈一开始和很多家长一样希望孩子成绩好，自己学历尚可，因此关注教育规划。
- **后期关系变化**：等她主动提出报奥数班时，妈妈不再把规划权牢牢抓在自己手里，而是倾听需求、提出建议，沟通后给出完善方案；她负责提出需求，妈妈作为成年人对接资源。

## 结论
- 孩子从被动接受到主动补课，转折点不是父母继续施压，而是自己看见同龄人差距和升学机会。
- 早期规划的价值可能延迟显现：语言和音乐基础在应试之外仍会反哺新技能。
- 面对孩子主动提出的需求，家长可以先问清弱项和班型，再对接资源，把选择变成共同方案。`;

/**
 * The third real notes (after asking for faithful, direct wording): faithful and direct, but only
 * three sections, the last with three topics in 8 points — and 「中心思想」 still copied.
 */
const REAL_CROWDED = `## 概览
她小学时先由妈妈安排学科和兴趣班，三年级因羡慕同学放松而懈怠，妈妈赌气撤班；四五年级她看到升学机会后主动要求补课，妈妈转为平等沟通，她顺利考上民办初中。如今她认为早期学习在英语和音乐上反哺成长。

## 小学低年级到三年级：被安排、懈怠与撤班 [00:10]
- **课程安排**：小学一二三年级，妈妈比较「鸡娃」，报了奥数、英语、语文等学科课，也重视画画、音乐等兴趣班。
- **听话执行**：她当时还没有太多自己的中心思想，爸妈安排什么就做什么，什么班都会去。
- **想放松**：三年级下半学期，她觉得兴趣班太多；同学放学邀请出去玩，妈妈以还有兴趣班为由拒绝，她开始想要放松的生活。
- **懈怠与撤班**：她在兴趣班里学得不扎实，常被老师批评，成绩也下降。妈妈没有严苛要求她继续努力，而是赌气说报班浪费精力、时间和钱，干脆撤班，让她自由到四五年级。

## 四五年级：主动要求报班并考上民办初中 [01:35]
- **升学机会出现**：当地最好的高中有一所附属民办初中，升入这所初中需要考试；她发现身边同学开始报班。
- **成绩差距引发焦虑**：她自认数学基础一般、没什么天赋，成绩与同学拉开差距，离好学校机会越来越远。
- **第一次主动报班**：她看到同龄人的变化和更好的学校，却觉得自己当时没有能力去追，于是主动提出想报辅导班考这所初中。
- **妈妈询问需求**：妈妈没有直接找老师，而是详细询问她的弱势科目、数学是几何还是代数薄弱、想上大班还是小班，征询意见后才确定辅导班。
- **结果**：后来她比较顺利地考上了这所初中。

## 长大后回望：早期学习反哺与沟通方式变化 [02:59]
- **学科补习主要对应试有用**：她认为数学、语文、英语等学科补习主要对应试教育有用，但英语帮助很大。
- **民族乐器后来反哺音乐**：她小时候学过琵琶和中阮，当时觉得民族乐器没什么意思；现在弹吉他上手很快，玩音乐很开心。
- **小时候不理解，主持人认为规划有帮助**：她承认小时候并不理解妈妈为什么报这么多兴趣班。主持人认为，小孩子容易受环境影响，妈妈早期方式并不是单纯增加压力，规划一直对她有帮助。
- **她同意并补充转变原因**：她同意，并补充自己小时候比较要强，一直想上好初中、好大学；了解更多信息渠道和升学机会后，观念才发生转变。
- **四年级以后重新报班**：她主要学奥数和英语，认为这两门帮助很大。
- **妈妈一开始关注规划**：她认为妈妈一开始和很多家长一样，希望孩子成绩好，加上自身学历尚可，比较关注教育规划。
- **四五年级后关系变平等**：四五年级她主动提出报班时，妈妈的状态已经不同：以前规划权牢牢掌握在妈妈手里，她有种被掌控的感觉；到四五六年级，两人关系变得更平等。
- **分工形成方案**：她提出需求，妈妈倾听并给出建议，多次沟通后形成方案；她负责表达需求，妈妈作为成年人帮她对接资源。

## 结论
- 早期安排的价值不一定在当时显现，可能多年后才通过语言、音乐等能力反哺。
- 孩子对学业的态度常由同伴状态和升学信息触发；目标出现后，主动表达需求更容易形成方案。
- 家长从直接安排转向倾听和对接资源，能让孩子在关键选择中参与决策。`;

const LEAD = "远程团队靠书面决策协作，会议只用来解决分歧；四十人跨三个时区，每周只开一次全员会。";
/** Sections of a talk on remote work, each on something else: a title and its body. */
const TOPICS: [string, string][] = [
  ["决定写成文档", "每个决定写成一页文档，在评论区讨论，代替开会。"],
  ["压缩重叠时间", "跨时区团队把重叠的工作时间压到每天两小时，其余时间各自专注。"],
  ["新人先读文档", "新人入职第一周只读文档，不安排任何会议，有问题就在文档里留言。"],
  ["季度线下聚会", "每季度见一次面，预算按人头固定拨付，行程由各组自己定。"],
  ["周报只写阻塞", "周报只写阻塞和求助，进度看看板就够了。"],
  ["招聘先看写作", "招聘优先看写作样本，面试只占一半权重。"],
  ["工具只留三样", "只保留文档、看板和即时消息三样工具，新工具要全员同意才加。"],
  ["薪资分城市", "薪资按城市分三档，搬家后下个季度调整。"],
  ["故障轮流值班", "线上故障按周轮流值班，交接时写清楚还没解决的问题。"],
  ["年底删规则", "每年年底把决定文档重读一遍，删掉已经过时的规则。"],
];

/** Notes in the prompt's shape: 概览, then one section per entry, with that time or none. */
function notes(stamps: (string | null)[], { overview = "## 概览", lead = LEAD } = {}): string {
  return [
    overview,
    lead,
    ...stamps.flatMap((stamp, i) => {
      const topic = TOPICS[i];
      if (!topic) throw new Error(`only ${TOPICS.length} topics`);
      const [title, body] = topic;
      return ["", stamp === null ? `## ${title}` : `## ${title} [${stamp}]`, body];
    }),
  ].join("\n");
}

describe("notesPlan", () => {
  /** One segment of `chars` Han characters lasting `ms`. */
  const plan = (ms: number, chars: number, text = "字".repeat(chars)) =>
    notesPlan([{ startMs: 0, endMs: ms, text }]);
  const MIN = 60_000;

  test("sections by duration, each boundary in the shorter tier", () => {
    const sections = (ms: number) => plan(ms, 2000).sections;
    expect(sections(3 * MIN)).toEqual({ min: 2, max: 4 });
    expect(sections(3 * MIN + 1)).toEqual({ min: 3, max: 5 });
    expect(sections(10 * MIN)).toEqual({ min: 3, max: 5 });
    expect(sections(10 * MIN + 1)).toEqual({ min: 4, max: 8 });
    expect(sections(30 * MIN)).toEqual({ min: 4, max: 8 });
    expect(sections(30 * MIN + 1)).toEqual({ min: 6, max: 12 });
    expect(sections(90 * MIN)).toEqual({ min: 6, max: 12 });
    expect(sections(90 * MIN + 1)).toEqual({ min: 8, max: 15 });
  });

  test("under 300 units: one or two sections, whatever the duration", () => {
    expect(plan(MIN, 299).sections).toEqual({ min: 1, max: 2 });
    expect(plan(30 * MIN, 299).sections).toEqual({ min: 1, max: 2 });
    expect(plan(30 * MIN, 300).sections).toEqual({ min: 4, max: 8 });
  });

  test("the length grows with the square root of the transcript, in fifties", () => {
    expect(notesPlan(interview()).length).toEqual({ min: 700, max: 1200 });
    expect(notesPlan(tutorial()).length).toEqual({ min: 450, max: 700 });
    // An hour of talk: a few thousand, nowhere near a third of the 20 000.
    expect(plan(60 * MIN, 20_000).length).toEqual({ min: 2000, max: 3350 });
  });

  test("a short clip is not padded: centred at most on 1.3× the transcript, never below 50~100", () => {
    // 18·√200 + 150 would be 405; the clip only has 200 × 1.3 = 260.
    expect(plan(MIN, 200).length).toEqual({ min: 200, max: 350 });
    expect(plan(10_000, 10).length).toEqual({ min: 50, max: 100 });
  });

  test("English is counted in words, 1.5 units each", () => {
    expect(plan(5 * MIN, 0, "word ".repeat(1000)).units).toBe(1500);
    expect(notesPlan(tutorial()).units).toBe(561);
    expect(textUnits("用 Claude Code 写 2 个 demo。")).toBe(9);
    expect(textUnits("かな한국，don't")).toBe(5.5);
  });
});

describe("the notes the user approved", () => {
  test("pass the gate and fit their own plan", () => {
    expect(notesQualityProblem(SAMPLE_INTERVIEW, interview())).toBeNull();
    expect(notesShapeProblems(SAMPLE_INTERVIEW, notesPlan(interview()), TITLE)).toEqual([]);
    expect(notesQualityProblem(SAMPLE_TUTORIAL, tutorial())).toBeNull();
    expect(notesShapeProblems(SAMPLE_TUTORIAL, notesPlan(tutorial()), TUTORIAL_TITLE)).toEqual([]);
  });
});

describe("the real notes for that interview", () => {
  test("pass the gate but are sent back: too many sections, a long overview, long paragraphs", () => {
    expect(notesQualityProblem(REAL_RETELLING, interview())).toBeNull();
    expect(notesShapeProblems(REAL_RETELLING, notesPlan(interview()), TITLE)).toEqual([
      "分了 7 节，目标 3~5 节",
      "概览写了约 180 字，应为 2~3 句、不超过 120 字",
      "有 3 段话超过 120 字（如「到三年级下半学期，她感觉…」），一节里有几件事就拆成条目",
    ]);
  });

  test("after the tightening, pass in shape but are sent back for telling what the recording does", () => {
    expect(notesQualityProblem(REAL_TELLING, interview())).toBeNull();
    expect(notesShapeProblems(REAL_TELLING, notesPlan(interview()), TITLE)).toEqual([
      "有 2 处转述（如「对话里确认」），应直接写内容",
    ]);
  });

  test("after asking for direct wording, pass in shape but are sent back for a crowded section", () => {
    expect(notesQualityProblem(REAL_CROWDED, interview())).toBeNull();
    expect(notesShapeProblems(REAL_CROWDED, notesPlan(interview()), TITLE)).toEqual([
      "有 1 节超过 5 条（如「长大后回望：早期学习反哺…」写了 8 条），一节只讲一个话题，按话题拆开",
    ]);
  });
});

describe("notesQualityProblem", () => {
  const segments = transcript(50, 600); // a line every 12 s for 10 minutes: 3~5 sections
  const good = notes(["02:00", "04:00", "08:00"]);

  test("too short: under 60 characters", () => {
    const sized = (length: number) => {
      const head = "## 概览\n";
      const tail = "\n\n## 决定写成文档 [00:12]";
      return head + "决".repeat(length - head.length - tail.length) + tail;
    };
    expect(notesQualityProblem(sized(60), transcript(5, 60))).toBeNull();
    expect(notesQualityProblem(sized(59), transcript(5, 60))).toBe("内容过短");
  });

  test("notes without a single ## section are no structure", () => {
    const flat = good.replace(/^## /gm, "### ");
    expect(notesQualityProblem(flat, segments)).toBe("缺少多级主题结构");
  });

  test("a short clip's note may be a title, its overview and one section", () => {
    const one = `# 远程团队怎么协作\n${LEAD}\n\n## 决定写成文档 [00:12 ~ 01:00]\n每个决定写成一页文档，在评论区讨论，代替开会。`;
    expect(notesQualityProblem(one, transcript(5, 60))).toBeNull();
  });

  test("the overview is the paragraph under the notes title, or a first ## 概览", () => {
    const sections = good.slice(good.indexOf("\n\n## "));
    expect(notesQualityProblem(`# 远程团队怎么协作${"\n"}${LEAD}${sections}`, segments)).toBeNull();
    expect(notesQualityProblem(`# 远程团队怎么协作${sections}`, segments)).toBe("缺少概览");
    // 总结 heads the overview only without a time: with one it is a section, and there is no 概览.
    const timed = notes(["02:00", "04:00", "08:00"], { overview: "## 阶段总结 [00:12]" });
    expect(notesQualityProblem(timed, segments)).toBe("缺少概览");
  });

  test("a section's time range starts at a line and ends after it, within the video", () => {
    expect(
      notesQualityProblem(notes(["02:00 ~ 04:00", "04:00 ~ 08:00", "08:00 ~ 10:00"]), segments),
    ).toBeNull();
    expect(
      notesQualityProblem(notes(["02:00-04:00", "04:00 – 08:00", "08:00～10:00"]), segments),
    ).toBeNull();
    expect(notesQualityProblem(notes(["02:05 ~ 04:00", "04:00", "08:00"]), segments)).toBe(
      "时间戳对不上转录（如 [02:05 ~ 04:00]）",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00 ~ 02:00", "08:00"]), segments)).toBe(
      "时间戳对不上转录（如 [04:00 ~ 02:00]）",
    );
    // The video ends at 10:00.
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:00 ~ 10:02"]), segments)).toBeNull();
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:00 ~ 10:03"]), segments)).toBe(
      "时间戳对不上转录（如 [08:00 ~ 10:03]）",
    );
  });

  test("an overview under ## 概览, 总结 or 概要", () => {
    const stamps = ["02:00", "04:00", "08:00"];
    expect(notesQualityProblem(notes(stamps, { overview: "## 开场" }), segments)).toBe("缺少概览");
    expect(notesQualityProblem(notes(stamps, { overview: "## 内容总结" }), segments)).toBeNull();
    expect(notesQualityProblem(notes(stamps, { overview: "## 概要" }), segments)).toBeNull();
  });

  test("a transcript under headings is not notes", () => {
    const copied = [
      "## 概览",
      LEAD,
      ...segments.slice(0, 10).flatMap((s, i) => ["", `## 第 ${i + 1} 段 [0${i}:00]`, s.text]),
    ].join("\n");
    expect(notesQualityProblem(copied, segments)).toBe("逐字复述转录过多，缺少综合提炼");
  });

  test("two section headings need a time, or one when the plan asks for one or two", () => {
    expect(notesQualityProblem(notes(["04:00", "08:00", null]), segments)).toBeNull();
    expect(notesQualityProblem(notes(["04:00", null, null]), segments)).toBe("小节标题缺少时间");
    // 125 units: 1~2 sections.
    expect(notesQualityProblem(notes(["00:12", null]), transcript(5, 60))).toBeNull();
    expect(notesQualityProblem(notes([null, null]), transcript(5, 60))).toBe("小节标题缺少时间");
  });

  test("a heading with a time is a section even when named like a conclusion, but not 概览's", () => {
    const named = notes(["04:00", "08:00", null]).replace(
      "## 决定写成文档 [04:00]",
      "## 实验结论 [04:00]",
    );
    expect(notesQualityProblem(named, segments)).toBeNull();
    const timedOverview = notes(["04:00", null, null], { overview: "## 概览 [00:00]" });
    expect(notesQualityProblem(timedOverview, segments)).toBe("小节标题缺少时间");
  });

  test("times on the bullets do not make up for none on the headings", () => {
    expect(notesQualityProblem(OLD_FORMAT, interview())).toBe("小节标题缺少时间");
  });

  test("a bracketed time must be within 3 s of a line's start", () => {
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:05"]), segments)).toBe(
      "时间戳对不上转录（如 [08:05]）",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:03"]), segments)).toBeNull();
  });

  test("a bracketed time must not be more than 2 s past the end", () => {
    // The last line starts at 10:00.5 and ends at 10:00.6.
    const tail = [...segments, { startMs: 600_500, endMs: 600_600, text: "最后一句很短" }];
    expect(notesQualityProblem(notes(["02:00", "04:00", "10:03"]), tail)).toBe(
      "时间戳对不上转录（如 [10:03]）",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00", "10:02"]), tail)).toBeNull();
  });

  test("a time in running text is not a link and is not checked", () => {
    expect(notesQualityProblem(`${good}\n\n站会固定在 10:31，十分钟内结束。`, segments)).toBeNull();
  });

  test("videos of 3 minutes or more must be covered past half way, by a bracketed time", () => {
    // 600 s: the latest bracketed time must be 05:00 or later; a clock time in the text is no link.
    const everyTen = transcript(60, 600);
    const clock = "\n\n每周复盘会定在 9:50 开始。";
    expect(notesQualityProblem(notes(["02:00", "04:50"]) + clock, everyTen)).toBe(
      "没有覆盖视频后半段",
    );
    expect(notesQualityProblem(notes(["02:00", "05:00"]), everyTen)).toBeNull();
    expect(notesQualityProblem(notes(["00:05", "00:10"]), transcript(50, 170))).toBeNull();
  });

  test("videos of 10 minutes or more must have a time in the middle third", () => {
    const everyTen = transcript(60, 600); // middle third: [03:20, 06:40)
    expect(notesQualityProblem(notes(["02:00", "06:40", "08:00"]), everyTen)).toBe(
      "没有覆盖视频中段",
    );
    expect(notesQualityProblem(notes(["02:00", "03:20", "08:00"]), everyTen)).toBeNull();
    expect(notesQualityProblem(notes(["02:00", "06:40", "08:00"]), transcript(59, 590))).toBeNull();
  });

  test("a range covers what it reaches into: no section has to start in the middle or the back half", () => {
    const everyTen = transcript(60, 600); // middle third: [03:20, 06:40)
    const problem = (...stamps: string[]) => notesQualityProblem(notes(stamps), everyTen);
    expect(problem("00:00 ~ 02:00", "02:00 ~ 08:00", "08:00 ~ 10:00")).toBeNull();
    // Ending where the middle begins, or starting where it ends, is not reaching into it.
    expect(problem("00:00 ~ 03:20", "06:40 ~ 10:00")).toBe("没有覆盖视频中段");
    expect(problem("00:00 ~ 03:30", "06:40 ~ 10:00")).toBeNull();
    expect(problem("00:00 ~ 03:20", "06:30 ~ 10:00")).toBeNull();
    // Five minutes: the back half starts at 02:30.
    const five = transcript(30, 300);
    expect(notesQualityProblem(notes(["00:00 ~ 02:00", "02:00 ~ 05:00"]), five)).toBeNull();
    expect(notesQualityProblem(notes(["00:00 ~ 01:00", "01:00 ~ 02:30"]), five)).toBe(
      "没有覆盖视频后半段",
    );
  });

  test("the section that starts last runs to the last line; a cut-off answer stops where the next would begin", () => {
    const everyTen = transcript(60, 600); // the last line starts at 09:50; 3 % of 10:00 is 18 s
    const problem = (...stamps: string[]) => notesQualityProblem(notes(stamps), everyTen);
    const short = "最后一节只写到 09:31，没有写到视频结尾";
    expect(problem("00:00 ~ 02:00", "02:00 ~ 06:00", "06:00 ~ 09:31")).toBe(short);
    expect(problem("00:00 ~ 02:00", "02:00 ~ 06:00", "06:00 ~ 09:32")).toBeNull();
    // Whichever section starts last, wherever it stands; a single time says nothing of the end.
    expect(problem("06:00 ~ 10:00", "00:00 ~ 02:00", "02:00 ~ 06:00")).toBeNull();
    expect(problem("06:00 ~ 09:31", "00:00 ~ 02:00", "02:00 ~ 06:00")).toBe(short);
    // A short video still gets 3 s at least; a long one 30 s at most.
    const minute = transcript(6, 60); // the last line starts at 00:50
    expect(notesQualityProblem(notes(["00:00 ~ 00:30", "00:30 ~ 00:46"]), minute)).toBe(
      "最后一节只写到 00:46，没有写到视频结尾",
    );
    const hour = transcript(360, 3600); // the last line starts at 59:50
    expect(
      notesQualityProblem(notes(["00:00 ~ 20:00", "20:00 ~ 40:00", "40:00 ~ 59:19"]), hour),
    ).toBe("最后一节只写到 59:19，没有写到视频结尾");
    expect(
      notesQualityProblem(notes(["00:00 ~ 20:00", "20:00 ~ 40:00", "40:00 ~ 59:20"]), hour),
    ).toBeNull();
    expect(problem("00:00 ~ 02:00", "02:00 ~ 06:00", "06:00")).toBeNull();
    // The approved interview notes, cut off before their last section's heading.
    const cut = SAMPLE_INTERVIEW.slice(0, SAMPLE_INTERVIEW.indexOf("## 回头看"));
    expect(notesQualityProblem(cut, interview())).toBe("最后一节只写到 03:35，没有写到视频结尾");
  });
});

describe("notesShapeProblems", () => {
  const PLAN: NotesPlan = {
    durationMs: 335_000,
    units: 1991,
    sections: { min: 3, max: 5 },
    length: { min: 700, max: 1200 },
  };
  /** SAMPLE_INTERVIEW with some text swapped out; a missing text is a mistake in the test. */
  const swap = (...pairs: [string, string][]) =>
    pairs.reduce((markdown, [from, to]) => {
      if (!markdown.includes(from)) throw new Error(`not in SAMPLE_INTERVIEW: ${from}`);
      return markdown.replace(from, to);
    }, SAMPLE_INTERVIEW);
  const shape = (markdown: string, plan = PLAN, title = TITLE) =>
    notesShapeProblems(markdown, plan, title);
  const lead = SAMPLE_INTERVIEW.split("\n")[1] ?? "";

  test("longer than 1.3× the plan's longest, measured like the plan", () => {
    const length = notesLength(SAMPLE_INTERVIEW);
    const tight = Math.floor(length / 1.3);
    expect(shape(SAMPLE_INTERVIEW, { ...PLAN, length: { min: 400, max: tight } })).toEqual([
      `写了约 ${Math.round(length)} 字，目标 400~${tight} 字`,
    ]);
    const loose = Math.ceil(length / 1.3);
    expect(shape(SAMPLE_INTERVIEW, { ...PLAN, length: { min: 400, max: loose } })).toEqual([]);
  });

  test("more than one section past the plan's most, 概览 and 结论 not counted", () => {
    expect(shape(SAMPLE_INTERVIEW, { ...PLAN, sections: { min: 1, max: 4 } })).toEqual([]);
    expect(shape(SAMPLE_INTERVIEW, { ...PLAN, sections: { min: 1, max: 3 } })).toEqual([
      "分了 5 节，目标 1~3 节",
    ]);
  });

  test("any ### heading", () => {
    expect(shape(`${SAMPLE_INTERVIEW}\n### 小结`)).toEqual(["用了 1 个 ### 标题，只用 ## 分节"]);
  });

  test("a section heading without its time", () => {
    const heading = "## 低年级：妈妈安排什么就学什么";
    expect(shape(swap([`${heading} [00:09 ~ 00:34]`, heading]))).toEqual([
      "有 1 节标题没有时间（如「低年级：妈妈安排什么就学…」）",
    ]);
  });

  test("times in the body: three or more, and more than there are sections", () => {
    const bold = ["起因是和同学对比", "表现是消极应付", "触发点", "第一次升学焦虑", "英语", "音乐"];
    const timed = (n: number) =>
      swap(...bold.slice(0, n).map((b): [string, string] => [`**${b}**`, `**${b}** [01:00]`]));
    expect(shape(timed(5))).toEqual([]);
    expect(shape(timed(6))).toEqual(["正文里写了 6 个时间，时间只写在小节标题上"]);
    // A one-section note may point at a couple of moments.
    const brief = [
      "## 概览",
      LEAD,
      "",
      "## 决定写成文档 [00:12]",
      "- **评论代替开会**：每个决定写成一页文档，在评论区讨论 [00:24]",
      "- **例外才开会**：评论里吵了三轮还没结论，才拉一个半小时的会 [00:36]",
    ].join("\n");
    expect(shape(brief)).toEqual([]);
    expect(shape(`${brief}\n- **会后补文档**：会上的结论当天写回文档 [00:48]`)).toEqual([
      "正文里写了 3 个时间，时间只写在小节标题上",
    ]);
  });

  test("an overview that is long, announces the video or carries a time", () => {
    expect(shape(swap([lead, "字".repeat(150)]))).toEqual([]);
    expect(shape(swap([lead, "字".repeat(151)]))).toEqual([
      "概览写了约 151 字，应为 2~3 句、不超过 120 字",
    ]);
    expect(shape(swap([lead, "这个视频讲一位北大学生怎么和妈妈一起把补课的事想明白。"]))).toEqual([
      "概览以「这个视频」开头，应直接说内容",
    ]);
    expect(shape(swap([lead, `${lead} [00:09]`]))).toEqual(["概览带了时间"]);
    const title = SAMPLE_INTERVIEW.split("\n")[0] ?? "";
    expect(shape(swap([title, `${title} [00:00]`]))).toEqual(["概览带了时间"]);
  });

  test("a paragraph over 120 outside the 概览 is to be split into points; a list item is not one", () => {
    const paragraph =
      "妈妈除了报奥数、英语、语文，也重视画画、音乐这类兴趣班。她当时全都照去，因为年纪小还没有自己的主见，爸妈安排什么就做什么。";
    expect(shape(swap([paragraph, "字".repeat(120)]))).toEqual([]);
    expect(shape(swap([paragraph, "字".repeat(121)]))).toEqual([
      "有 1 段话超过 120 字（如「字字字字字字字字字字字字…」），一节里有几件事就拆成条目",
    ]);
    expect(shape(swap([paragraph, `- ${"字".repeat(121)}`]))).toEqual([]);
    expect(shape(swap([lead, "字".repeat(130)]))).toEqual([]);
  });

  test("an overview that restates the title, topic tags aside", () => {
    // 10 of the title's 17 bigrams: 0.59 against the title, 0.48 if its tags were counted.
    expect(shape(swap([lead, "小时候妈妈逼我上的补习"]))).toEqual([
      "概览只是复述标题（相似度 0.59）",
    ]);
  });

  test("more than one passage retelling who said what, paragraphs included", () => {
    const told = swap(
      ["妈妈除了报奥数", "她提到妈妈除了报奥数"],
      ["**孩子的观念多来自同龄人**", "**UP主介绍孩子的观念多来自同龄人**"],
    );
    expect(shape(told)).toEqual(["有 2 处转述（如「她提到」），应直接写内容"]);
  });

  test("a section of more than 5 points, sub-points not counted, the 总结 included", () => {
    const last = "- **从掌控到平等**：";
    const more = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `- **补充${i}**：第${i}件完全不同的事，编号${i * 7919}。`,
      ).join("\n");
    expect(shape(swap([last, `${more(1)}\n${last}`]))).toEqual([]);
    expect(shape(swap([last, `${more(2)}\n${last}`]))).toEqual([
      "有 1 节超过 5 条（如「回头看：观念从哪来，妈妈…」写了 6 条），一节只讲一个话题，按话题拆开",
    ]);
    const nested = "  - 子条目一，讲一个细节。\n  - 子条目二，讲另一个细节。";
    expect(shape(swap([last, `${more(1)}\n${nested}\n${last}`]))).toEqual([]);
    const conclusions = `${SAMPLE_INTERVIEW}\n${more(3)}`;
    expect(shape(conclusions)).toEqual([
      "有 1 节超过 5 条（如「总结」写了 6 条），一节只讲一个话题，按话题拆开",
    ]);
  });

  test("telling what the recording does, anywhere, or retelling after a bold label", () => {
    const once = swap(["**英语**：", "**英语**：对话里提到，"]);
    expect(shape(once)).toEqual([]);
    expect(
      shape(swap(["**英语**：", "**英语**：对话里提到，"], ["**音乐**：", "**音乐**：她提到"])),
    ).toEqual(["有 2 处转述（如「对话里提到」），应直接写内容"]);
    expect(
      shape(
        swap(["**英语**：", "**英语**：讲述者表示"], ["**音乐**：", "**音乐**：小时候视频中说"]),
      ),
    ).toEqual(["有 2 处转述（如「讲述者表示」），应直接写内容"]);
  });

  test("saying whose view it is, is not retelling", () => {
    // The sample already has 「**主持人认为妈妈是对的**」.
    expect(
      shape(swap(["**孩子的观念多来自同龄人**", "**主持人也觉得孩子的观念多来自同龄人**"])),
    ).toEqual([]);
  });

  test("two passages saying the same thing, a paragraph and a bullet alike", () => {
    const again =
      "- 妈妈除了报奥数、英语和语文，也重视画画、音乐这类兴趣班；她当时全都照去，因为年纪小没有自己的主见，" +
      "爸妈安排什么就做什么。";
    expect(shape(swap(["- **英语**：", `${again}\n- **英语**：`]))).toEqual([
      "有 1 对条目意思重复（如「妈妈除了报奥数、英语、语…」和「妈妈除了报奥数、英语和语…」，相似度 0.89）",
    ]);
  });

  test("lines in a code block are not passages", () => {
    const code = ["```", "git push origin main", "git pull origin main", "```"].join("\n");
    expect(shape(swap(["- **英语**：", `${code}\n\n- **英语**：`]))).toEqual([]);
  });

  test("a table needs 3 data rows and at most 4 columns", () => {
    const table = (rows: number, columns: number) =>
      [
        "",
        `| ${Array.from({ length: columns }, (_, c) => `列${c}`).join(" | ")} |`,
        `|${" --- |".repeat(columns)}`,
        ...Array.from(
          { length: rows },
          (_, r) => `| ${Array.from({ length: columns }, (_, c) => `${r}${c}`).join(" | ")} |`,
        ),
      ].join("\n");
    expect(shape(SAMPLE_INTERVIEW + table(3, 4))).toEqual([]);
    expect(shape(SAMPLE_INTERVIEW + table(2, 4))).toEqual([
      "表格只有 2 行数据，不到 3 行应改用列表",
    ]);
    expect(shape(SAMPLE_INTERVIEW + table(3, 5))).toEqual(["表格有 5 列，最多 4 列"]);
  });
});

describe("length and transcript rendering", () => {
  test("notes are measured like the plan: no timestamps, marks or punctuation, English by word", () => {
    // 概览 2 + 结论一 3 + 用 1 + Claude 1.5 + a 1.5 + b 1.5
    expect(
      notesLength("## 概览\n\n- **结论一**，用 Claude [01:05]\n\n| a | b |\n| --- | --- |"),
    ).toBe(10.5);
  });

  test("[HH:MM:SS] lines, whitespace collapsed, empty lines dropped, in time order", () => {
    const clean = cleanSegments([
      { startMs: 3_725_000, endMs: 3_726_000, text: "  later\n text " },
      { startMs: 5_000, endMs: 6_000, text: "first" },
      { startMs: 7_000, endMs: 8_000, text: "   " },
    ]);
    expect(renderTranscript(clean)).toBe("[00:00:05] first\n[01:02:05] later text");
  });

  test("a zero hour is dropped from clickable times; other hours and running text stay", () => {
    expect(withShortTimes("## 甲 [00:00:06 ~ 00:01:30]")).toBe("## 甲 [00:06 ~ 01:30]");
    expect(withShortTimes("## 乙 [0:02:50-0:03:35]")).toBe("## 乙 [02:50-03:35]");
    expect(withShortTimes("## 丙 [1:02:03 ~ 1:10:00]")).toBe("## 丙 [1:02:03 ~ 1:10:00]");
    expect(withShortTimes("见 [00:01:30] 和 [12:00]")).toBe("见 [01:30] 和 [12:00]");
    expect(withShortTimes("10:30 开会，00:00:10 结束")).toBe("10:30 开会，00:00:10 结束");
  });

  test("a section that ends before the next one starts is stretched to it; nothing else moves", () => {
    const notes = [
      "# 标题",
      "导语提到 [03:00 ~ 03:10]。",
      "## 甲 [00:00 ~ 01:30]",
      "- 要点 [02:00 ~ 02:10]",
      "## 乙 [02:50 ~ 03:35]",
      "## 丙 [04:32 ~ 05:35]",
      "## 总结",
    ].join("\n");
    expect(withContiguousRanges(notes).split("\n")).toEqual([
      "# 标题",
      "导语提到 [03:00 ~ 03:10]。",
      "## 甲 [00:00 ~ 02:50]",
      "- 要点 [02:00 ~ 02:10]",
      "## 乙 [02:50 ~ 04:32]",
      "## 丙 [04:32 ~ 05:35]",
      "## 总结",
    ]);
    // Already joined, overlapping, or out of order: as written.
    for (const kept of [
      "## 甲 [00:00 ~ 01:30]\n## 乙 [01:30 ~ 02:00]",
      "## 甲 [00:00 ~ 01:40]\n## 乙 [01:30 ~ 02:00]",
      "## 甲 [03:00 ~ 03:30]\n## 乙 [01:30 ~ 02:00]",
    ]) {
      expect(withContiguousRanges(kept)).toBe(kept);
    }
    // The separator and the rest of the line are kept.
    expect(withContiguousRanges("## 甲 [00:00-01:20] 和 [05:00]\n## 乙 [01:30–02:00]")).toBe(
      "## 甲 [00:00-01:30] 和 [05:00]\n## 乙 [01:30–02:00]",
    );
    expect(withContiguousRanges("## 甲 [1:00:00 ~ 1:05:00]\n## 乙 [1:10:00 ~ 1:20:00]")).toBe(
      "## 甲 [1:00:00 ~ 1:10:00]\n## 乙 [1:10:00 ~ 1:20:00]",
    );
  });

  test("the model reads 20–40 s stretches, each starting at a transcript line, every word kept in order", () => {
    // As recognised on 12-09: a short line every 2 s, a sentence ending now and then.
    const clean = cleanSegments(
      Array.from({ length: 300 }, (_, i) => ({
        startMs: i * 2_000,
        endMs: i * 2_000 + 1_900,
        text: i % 7 === 6 ? `第${i}句结束。` : `第${i}句`,
      })),
    );
    const lines = transcriptLines(clean);
    const starts = new Set(clean.map((s) => s.startMs));
    expect(lines.every((line) => starts.has(line.startMs))).toBe(true);
    expect(lines.map((line) => line.text).join("")).toBe(clean.map((s) => s.text).join(""));
    expect(lines.at(-1)?.endMs).toBe(clean.at(-1)?.endMs);
    for (const [i, line] of lines.entries()) {
      const next = lines[i + 1];
      if (!next) continue;
      const span = next.startMs - line.startMs;
      expect(span).toBeLessThanOrEqual(40_000);
      // Closed early only at a sentence's end, never before 20 s.
      if (span < 40_000) expect(span >= 20_000 && /。$/.test(line.text)).toBe(true);
    }
    // One time for every dozen lines or so, not one for each.
    expect(lines.length).toBeLessThan(clean.length / 8);
  });

  test("a new speaker starts a new stretch; words that are not Chinese keep their space", () => {
    const lines = transcriptLines([
      { startMs: 0, endMs: 1_000, text: "成绩好吗？", speaker: 0 },
      { startMs: 1_000, endMs: 2_000, text: "有过波动。", speaker: 1 },
      { startMs: 2_000, endMs: 3_000, text: "git push", speaker: 1 },
      { startMs: 3_000, endMs: 4_000, text: "origin main", speaker: 1 },
    ]);
    expect(renderTranscript(lines)).toBe(
      "[00:00:00] 说话人 1：成绩好吗？\n[00:00:01] 说话人 2：有过波动。git push origin main",
    );
  });

  test("lines say who speaks when speakers were told apart", () => {
    expect(
      renderTranscript([
        { startMs: 0, endMs: 1_000, text: "成绩好吗？", speaker: 0 },
        { startMs: 1_000, endMs: 2_000, text: "有过波动。", speaker: 1 },
      ]),
    ).toBe("[00:00:00] 说话人 1：成绩好吗？\n[00:00:01] 说话人 2：有过波动。");
  });

  test("timestamps are read in every form the notes use", () => {
    expect(notesTimestamps("a [01:05] b 1:02:03 c [12:00:00]")).toEqual([65, 3723, 43_200]);
  });
});

describe("notesOnly", () => {
  const fenced = (body: string, open = "```markdown", close = "```") =>
    `${open}\n${body}\n${close}`;
  /** Notes without a title: the overview stands above the first heading. */
  const untitled = `${LEAD}\n\n## 决定写成文档 [00:12]\n每个决定写成一页文档。`;
  const code = "```bash\ngit revert HEAD\n```";

  test("notes as they should come are left exactly as they are", () => {
    for (const whole of [SAMPLE_INTERVIEW, SAMPLE_TUTORIAL, untitled]) {
      expect(notesOnly(whole)).toBe(whole);
    }
    // Code blocks are part of the notes: as the very last thing, and closed above the first heading.
    const ending = `${SAMPLE_TUTORIAL}\n\n${code}`;
    expect(notesOnly(ending)).toBe(ending);
    const early = untitled.replace("\n\n## ", `\n\n${code}\n\n## `);
    expect(notesOnly(`${early}\n\n\`\`\``)).toBe(`${early}\n\n\`\`\``);
  });

  test("a fence around the whole answer goes, whatever it is called; fences inside stay", () => {
    const wrappers = [
      ["```markdown", "```"],
      ["```", "```"],
      ["```md", "```"],
      ["~~~Markdown", "~~~"],
      ["````markdown", "````"],
    ];
    for (const [open, close] of wrappers) {
      expect(notesOnly(fenced(SAMPLE_INTERVIEW, open, close))).toBe(SAMPLE_INTERVIEW);
    }
    expect(notesOnly(fenced(untitled))).toBe(untitled);
    const inside = SAMPLE_TUTORIAL.replace("## 分支与合并", `${code}\n\n## 分支与合并`);
    expect(inside).not.toBe(SAMPLE_TUTORIAL);
    expect(notesOnly(fenced(inside))).toBe(inside);
    // A wrapper never closed: the last fence belongs to the notes' own code block.
    const ending = `${SAMPLE_TUTORIAL}\n\n${code}`;
    expect(notesOnly(`\`\`\`markdown\n${ending}`)).toBe(ending);
    // A fence in another language is not a wrapper.
    expect(notesOnly(fenced(untitled, "```text"))).toBe(fenced(untitled, "```text"));
  });

  test("whatever comes before the notes title goes, a fence opened there too", () => {
    const leadIn = "好的，以下是根据转录整理的笔记：\n\n";
    expect(notesOnly(leadIn + SAMPLE_INTERVIEW)).toBe(SAMPLE_INTERVIEW);
    expect(notesOnly(leadIn + fenced(SAMPLE_INTERVIEW))).toBe(SAMPLE_INTERVIEW);
  });

  test("an answer without a heading is not notes yet", () => {
    expect(notesOnly("好的，以下是笔记：")).toBeNull();
    expect(notesOnly("```markdown\n#")).toBeNull();
  });

  test("an answer still arriving shows only notes, growing: never the lead-in or the fence", () => {
    const answer = `好的，以下是笔记：\n\n${fenced(SAMPLE_INTERVIEW)}`;
    const drafts = Array.from({ length: answer.length + 1 }, (_, length) =>
      notesOnly(answer.slice(0, length).trim()),
    );
    const started = drafts.findIndex((draft) => draft !== null);
    expect(answer.slice(0, started)).toEndWith("# 补");
    const shown = drafts.slice(started);
    expect(shown.every((draft) => draft !== null && SAMPLE_INTERVIEW.startsWith(draft))).toBe(true);
    expect(shown.at(-1)).toBe(SAMPLE_INTERVIEW);
  });
});

describe("writeNotes", () => {
  // transcript(50, 600): 1250 units over 10 minutes, so 3~5 sections and 600~1000 characters.
  const good = notes(["02:00", "04:00", "08:00"]);
  /** Passes the quality gate, but 10 sections where the plan has at most 5. */
  const crowded = notes([
    "01:00",
    "02:00",
    "03:00",
    "04:00",
    "05:00",
    "06:00",
    "07:00",
    "08:00",
    "09:00",
    "09:48",
  ]);
  const credentials: Credentials = {
    provider: "openai_compatible",
    baseUrl: "https://llm.example.com/v1/",
    model: "deepseek-chat",
    apiKey: "sk-test",
  };

  /**
   * An answer from a reasoning model: `reasoning_content` first, then the notes. `end` is how the
   * stream finishes when not the usual way: it just closes, or the output limit cuts it.
   */
  type Thought = { thinking: string; notes: string; end?: "closed" | "length" };
  const pieces = (text: string) => text.match(/[\s\S]{1,7}/g) ?? [];

  /**
   * Streams each answer as server-sent events, one network chunk per 7 characters; a number
   * answers with that HTTP status instead, a function picks the answer from the prompt.
   */
  function chat(
    ...answers: (string | number | Thought | ((prompt: string) => string | number | Thought))[]
  ) {
    const prompts: string[] = [];
    const systems: string[] = [];
    const encoder = new TextEncoder();
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://llm.example.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      systems.push(body.messages[0].content);
      prompts.push(body.messages.at(-1).content);
      const scripted = answers[Math.min(prompts.length, answers.length) - 1] ?? "";
      const answer =
        typeof scripted === "function" ? scripted(body.messages.at(-1).content) : scripted;
      if (typeof answer === "number") return new Response("{}", { status: answer });
      const { thinking, notes, end }: Thought =
        typeof answer === "string" ? { thinking: "", notes: answer } : answer;
      const deltas = [
        ...pieces(thinking).map((piece) => ({ reasoning_content: piece })),
        ...pieces(notes).map((piece) => ({ content: piece })),
      ];
      const cut = { choices: [{ delta: {}, finish_reason: "length" }] };
      const events = [
        ...deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`),
        ...(end === "length" ? [`data: ${JSON.stringify(cut)}\n\n`] : []),
        ...(end === "closed" ? [] : ["data: [DONE]\n\n"]),
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode(event));
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, prompts, systems };
  }

  const run = (
    fetch: typeof globalThis.fetch,
    {
      segments = transcript(50, 600),
      title = "测试视频",
      signal = new AbortController().signal,
      onProgress = (_percent: number) => {},
      onDraft = undefined as ((draft: string) => void) | undefined,
      onThinking = undefined as ((thinking: string) => void) | undefined,
      concurrency = 2,
    } = {},
  ) =>
    writeNotes(
      // Pauses between attempts are not waited for, but still end when the job is cancelled.
      { fetch, userAgent: "test", concurrency, pause: (_ms, at) => sleep(0, at) },
      { title, platform: "upload", sourceUrl: null, segments },
      credentials,
      signal,
      onProgress,
      { onDraft, onThinking },
    );

  /** Every draft, thinking and progress report of one run, in the order they came. */
  function watch() {
    const drafts: string[] = [];
    const thoughts: string[] = [];
    const progress: number[] = [];
    const events: ({ draft: string } | { thinking: string } | { progress: number })[] = [];
    return {
      drafts,
      thoughts,
      progress,
      events,
      onDraft: (draft: string) => {
        drafts.push(draft);
        events.push({ draft });
      },
      onThinking: (thinking: string) => {
        thoughts.push(thinking);
        events.push({ thinking });
      },
      onProgress: (percent: number) => {
        progress.push(percent);
        events.push({ progress: percent });
      },
    };
  }

  /** Each draft extends the one before it. */
  const growing = (drafts: readonly string[]) =>
    drafts.every((draft, i) => i === 0 || draft.startsWith(drafts[i - 1] ?? "\0"));

  test("the approved interview notes are saved as they are, after one request", async () => {
    const { fetch, prompts } = chat(SAMPLE_INTERVIEW);
    expect(await run(fetch, { segments: interview(), title: TITLE })).toEqual({
      markdown: SAMPLE_INTERVIEW,
      model: "deepseek-chat",
    });
    expect(prompts).toHaveLength(1);
    const user = prompts[0] ?? "";
    const order = [
      `标题：${TITLE}`,
      "时长：5 分 35 秒",
      "<transcript>\n[00:00:00] 这一句讲的是补习和升学",
      "</transcript>",
      "# 标题",
      "（共 3~5 节，",
    ].map((part) => user.indexOf(part));
    expect(order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1))).toBe(true);
    expect(user).toEndWith(
      "全文约 700~1200 字（时间和 Markdown 符号不算）。宁可少写几节，也不要凑数。",
    );
  });

  test("notes written with the transcript's [HH:MM:SS] are saved with the hour dropped, and watched that way", async () => {
    const withHours = SAMPLE_INTERVIEW.replace(
      /\[(\d{2}:\d{2}) ~ (\d{2}:\d{2})\]/g,
      "[00:$1 ~ 00:$2]",
    );
    expect(withHours).not.toBe(SAMPLE_INTERVIEW);
    const seen = watch();
    const { fetch } = chat(withHours);
    expect((await run(fetch, { segments: interview(), title: TITLE, ...seen })).markdown).toBe(
      SAMPLE_INTERVIEW,
    );
    // Every draft is the start of what is saved: a time shows up whole and short, or not yet.
    expect(seen.drafts.length).toBeGreaterThan(100);
    expect(seen.drafts.every((draft) => SAMPLE_INTERVIEW.startsWith(draft))).toBe(true);
    expect(seen.drafts.at(-1)).toBe(SAMPLE_INTERVIEW);
  });

  test("a section range that stops short of the next section is saved reaching it", async () => {
    const gapped = SAMPLE_INTERVIEW.replace("[02:50 ~ 03:35]", "[02:50 ~ 03:05]");
    expect(gapped).not.toBe(SAMPLE_INTERVIEW);
    const { fetch } = chat(gapped);
    expect((await run(fetch, { segments: interview(), title: TITLE })).markdown).toBe(
      SAMPLE_INTERVIEW,
    );
  });

  test("a 45-minute video is asked for 6~12 sections, a transcript under 300 units for 1~2", async () => {
    const long = chat("## 概览\n太短");
    await run(long.fetch, { segments: transcript(200, 2700) }).catch(() => {});
    expect(long.prompts[0]).toContain("时长：45 分钟");
    expect(long.prompts[0]).toContain("（共 6~12 节，");
    expect(long.prompts[0]).toContain("全文约 1050~1800 字");
    const brief = chat("## 概览\n太短");
    await run(brief.fetch, { segments: transcript(5, 60) }).catch(() => {});
    expect(brief.prompts[0]).toContain("（共 1~2 节，");
    expect(brief.prompts[0]).toContain("全文约 100~200 字");
  });

  test("notes in the old shape are written again once, naming the problem", async () => {
    const { fetch, prompts } = chat(OLD_FORMAT, SAMPLE_INTERVIEW);
    expect(await run(fetch, { segments: interview(), title: TITLE })).toEqual({
      markdown: SAMPLE_INTERVIEW,
      model: "deepseek-chat",
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("上次结果不合格（小节标题缺少时间）");
  });

  test("a write-up the provider did not finish is never saved, however whole it looks", async () => {
    // Cut inside the last section: every heading is there, so the gate has nothing to object to.
    const cut = SAMPLE_INTERVIEW.slice(0, SAMPLE_INTERVIEW.indexOf("- **从掌控到平等**"));
    expect(notesQualityProblem(cut, interview())).toBeNull();
    const closed = chat({ thinking: "", notes: cut, end: "closed" });
    await expect(run(closed.fetch, { segments: interview(), title: TITLE })).rejects.toMatchObject({
      code: "llm_failed",
      detail: "接口的回答没写完，连接就断了",
    });
    expect(closed.prompts).toHaveLength(2);
    const limited = chat({ thinking: "", notes: cut, end: "length" });
    await expect(run(limited.fetch, { segments: interview(), title: TITLE })).rejects.toMatchObject(
      {
        code: "llm_failed",
        detail: "接口的模型达到了输出长度上限，内容没有写完（length）",
      },
    );
    // Asked once more with room to write, and cut again.
    expect(limited.prompts).toHaveLength(2);
  });

  test("notes failing twice are never returned", async () => {
    const { fetch, prompts } = chat("## 概览\n太短");
    await expect(run(fetch)).rejects.toMatchObject({
      code: "llm_failed",
      detail: "AI 返回的笔记质量未达标：内容过短",
    });
    expect(prompts).toHaveLength(2);
  });

  test("notes that stray from the plan are revised from the notes alone, with what was measured", async () => {
    const { fetch, prompts, systems } = chat(crowded, good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(2);
    expect(systems[1]).toBe(systems[0] ?? "");
    const revise = prompts[1] ?? "";
    expect(revise).toContain(`<notes>\n${crowded}\n</notes>`);
    expect(revise).toContain("- 分了 10 节，目标 3~5 节");
    expect(revise).toContain("（共 3~5 节，");
    expect(revise).toEndWith(
      "全文约 600~1000 字（时间和 Markdown 符号不算）。宁可少写几节，也不要凑数。",
    );
    expect(revise).not.toContain("第0句讲的是");
  });

  test("an overview restating the video's title is sent back to be revised", async () => {
    const { fetch, prompts } = chat(good);
    await run(fetch, { title: `${LEAD} #远程办公` });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("- 概览只是复述标题（相似度 1.00）");
  });

  test("a revision that breaks a timestamp is not used", async () => {
    const { fetch } = chat(crowded, notes(["02:00", "04:00", "08:05"]));
    expect(await run(fetch)).toEqual({ markdown: crowded, model: "deepseek-chat" });
  });

  test("a revision with as many problems is used only when shorter, one with more never", async () => {
    // Ten sections: one problem (分了 10 节) either way.
    const [, body] = TOPICS[0] ?? ["", ""];
    const shorter = crowded.replace(body, "决定都写成文档。");
    const longer = crowded.replace(body, `${body}例外情况才开会，会后也要补一页文档。`);
    const worse = `${shorter}\n### 小结`;
    expect((await run(chat(crowded, shorter).fetch)).markdown).toBe(shorter);
    expect((await run(chat(crowded, longer).fetch)).markdown).toBe(crowded);
    expect((await run(chat(crowded, worse).fetch)).markdown).toBe(crowded);
  });

  test("a revision that fails keeps the notes that passed the gate", async () => {
    const { fetch, prompts } = chat(crowded, 500);
    expect(await run(fetch)).toEqual({ markdown: crowded, model: "deepseek-chat" });
    expect(prompts).toHaveLength(3); // the chat client retries a 500 once
  });

  test("a job cancelled during revision is still cancelled", async () => {
    const controller = new AbortController();
    const { fetch } = chat(crowded, 500);
    const cancelling = (async (input: string | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      if (response.status === 500) controller.abort();
      return response;
    }) as unknown as typeof globalThis.fetch;
    await expect(run(cancelling, { signal: controller.signal })).rejects.toMatchObject({
      code: "canceled",
    });
  });

  test("never more than three requests for the write-up", async () => {
    const { fetch, prompts } = chat("## 概览\n太短", crowded, crowded);
    expect(await run(fetch)).toEqual({ markdown: crowded, model: "deepseek-chat" });
    expect(prompts).toHaveLength(3);
  });

  test("the draft is the whole write-up so far, ending with the notes", async () => {
    const seen = watch();
    const { fetch } = chat(good);
    expect(await run(fetch, seen)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(seen.drafts.length).toBeGreaterThan(10);
    expect(growing(seen.drafts)).toBe(true);
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("an answer in a fence, after a lead-in, is checked, shown and saved as the notes alone", async () => {
    const answer = `好的，以下是笔记：\n\n\`\`\`markdown\n${crowded}\n\`\`\``;
    const seen = watch();
    const { fetch, prompts } = chat(answer, `\`\`\`\n${good}\n\`\`\``);
    expect(await run(fetch, seen)).toEqual({ markdown: good, model: "deepseek-chat" });
    // Too many sections: sent back as the notes alone, and the revision is unwrapped as well.
    expect(prompts[1]).toContain(`<notes>\n${crowded}\n</notes>`);
    expect(seen.drafts.length).toBeGreaterThan(10);
    expect(seen.drafts.every((draft) => crowded.startsWith(draft))).toBe(true);
    expect(seen.drafts.at(-1)).toBe(crowded);
    // A rewrite after the gate comes wrapped as readily as a first answer.
    const rewritten = chat("## 概览\n太短", `\`\`\`markdown\n${good}\n\`\`\``);
    expect((await run(rewritten.fetch)).markdown).toBe(good);
  });

  test("a rewrite after the gate starts the draft over", async () => {
    const short = "## 概览\n太短";
    const seen = watch();
    await run(chat(short, good).fetch, seen);
    const first = seen.drafts.findIndex((draft) => !short.startsWith(draft));
    expect(first).toBeGreaterThan(0);
    expect(growing(seen.drafts.slice(0, first))).toBe(true);
    expect(growing(seen.drafts.slice(first))).toBe(true);
    expect(good.startsWith(seen.drafts[first] ?? "\0")).toBe(true);
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("a revision moves progress but never the draft", async () => {
    const seen = watch();
    expect(await run(chat(crowded, good).fetch, seen)).toEqual({
      markdown: good,
      model: "deepseek-chat",
    });
    expect(seen.drafts.at(-1)).toBe(crowded);
    // After the last draft and its own progress report: the revision's.
    const lastDraft = seen.events.findLastIndex((event) => "draft" in event);
    const after = seen.events
      .slice(lastDraft + 2)
      .map((event) => ("progress" in event ? event.progress : -1));
    expect(after.slice(0, -1).length).toBeGreaterThan(1);
    expect(after.slice(0, -1).every((percent) => percent >= 90 && percent < 100)).toBe(true);
    expect(after.at(-1)).toBe(100);
  });

  test("progress: 0 while the model thinks, then 5~90 growing with what is written", async () => {
    const seen = watch();
    await run(chat(SAMPLE_INTERVIEW).fetch, { segments: interview(), title: TITLE, ...seen });
    expect(seen.progress[0]).toBe(0);
    expect(seen.progress.at(-1)).toBe(100);
    const writing = seen.progress.slice(1, -1);
    expect(writing.length).toBe(seen.drafts.length);
    // One report for each time the draft moves. 914 of the plan's 1200 at most: about 3/4 of 85.
    expect(writing.every((percent) => percent >= 5 && percent < 90)).toBe(true);
    expect((writing.at(-1) ?? 0) - (writing[0] ?? 0)).toBeGreaterThan(50);
  });

  /** An outline the way the chunk prompt asks: the chunk's first and last times, over 100 characters. */
  const outline = (prompt: string) => {
    const stamps = [...prompt.matchAll(/\[(\d{2}:\d{2}:\d{2})\]/g)].map((m) => m[1]);
    const [first, last] = [stamps[0], stamps.at(-1)];
    return `- 先讲背景和方法 [${first}]\n- 结尾的结论 [${last}]\n${"补充说明".repeat(20)}`;
  };
  const isOutline = (prompt: string) => prompt.startsWith("视频标题");
  /**
   * Two hours, a line every 3 s: about 100 000 characters rendered, far past what is written up
   * in one request. `LONG_NOTES` are notes for it — and for its first 45 minutes or more.
   */
  const long = () => transcript(2400, 7200);
  const LONG_NOTES = notes(["00:20:00", "00:40:00", "01:10:00"]);

  test("a transcript of up to 45 000 characters rendered is written up in one request; a longer one is outlined first", async () => {
    // About 51 minutes, with room left in the last line to make it 45 000 to the character.
    const lines = long().slice(0, 1020);
    const room = 45_000 - asSent(lines).length;
    expect(room).toBeGreaterThan(0);
    const padded = (extra: number) =>
      lines.map((line, i) =>
        i < lines.length - 1 ? line : { ...line, text: line.text + "字".repeat(room + extra) },
      );
    const writeUp = notes(["00:20:00", "00:40:00"]);
    for (const [extra, outlined] of [
      [0, false],
      [1, true],
    ] as const) {
      const { fetch, prompts } = chat((prompt) => (isOutline(prompt) ? outline(prompt) : writeUp));
      await run(fetch, { segments: padded(extra) });
      expect({
        rendered: asSent(padded(extra)).length,
        outlined: isOutline(prompts[0] ?? ""),
        requests: prompts.length > 1,
      }).toEqual({ rendered: 45_000 + extra, outlined, requests: outlined });
    }
  });

  test("a long transcript is condensed in as few chunks as keep each to about 10 000 characters, all about the same size", async () => {
    const segments = long();
    const { fetch, prompts } = chat((prompt) => (isOutline(prompt) ? outline(prompt) : LONG_NOTES));
    await run(fetch, { segments });
    const chunks = prompts.filter(isOutline).map((prompt) => {
      const [, numbering = ""] = /这是第 (\d+\/\d+) 段/.exec(prompt) ?? [];
      return { numbering, chars: prompt.slice(prompt.indexOf("原始转录：\n")).length };
    });
    const count = Math.ceil(asSent(segments).length / 10_000);
    expect(chunks.map(({ numbering }) => numbering).sort()).toEqual(
      Array.from({ length: count }, (_, i) => `${i + 1}/${count}`).sort(),
    );
    const sizes = chunks.map(({ chars }) => chars);
    expect(Math.max(...sizes)).toBeLessThan(10_100);
    // No chunk is more than a couple of lines away from any other: no tail of a few lines.
    const longest = Math.max(...transcriptLines(segments).map((line) => asSent([line]).length));
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(2 * longest);
  });

  test("a transcript past 18 000 characters that the provider refuses as a bad request is condensed after all, once", async () => {
    // About 30 000 characters: written up in one request, unless the model cannot take it.
    const segments = transcript(720, 2160);
    const writeUp = notes(["00:15:00", "00:24:00"]);
    const seen = watch();
    const refused = chat(400, (prompt) => (isOutline(prompt) ? outline(prompt) : writeUp));
    expect((await run(refused.fetch, { segments, ...seen })).markdown).toBe(
      withShortTimes(writeUp),
    );
    // The whole transcript first; refused, the same in chunks; then the write-up from the outlines.
    const kinds = refused.prompts.map((prompt) => (isOutline(prompt) ? "outline" : "write-up"));
    const chunks = Math.ceil(asSent(segments).length / 10_000);
    expect(kinds).toEqual(["write-up", ...Array(chunks).fill("outline"), "write-up"]);
    expect(refused.prompts[0]).toContain("<transcript>\n[00:00:00] 第0句");
    expect(refused.prompts.at(-1)).toContain("<transcript>\n转录较长，以下是逐段证据提纲");
    // Nothing was shown of the refused request; the outlines take progress to 60 as usual.
    const firstDraft = seen.events.findIndex((event) => "draft" in event);
    expect(seen.events.slice(0, firstDraft)).toContainEqual({ progress: 60 });
    // Refused again with the outlines: that is the answer.
    const twice = chat((prompt) => (isOutline(prompt) ? outline(prompt) : 400));
    await expect(run(twice.fetch, { segments })).rejects.toMatchObject({
      code: "llm_failed",
      detail: "接口返回 HTTP 400",
    });
    expect(twice.prompts.filter((prompt) => !isOutline(prompt))).toHaveLength(2);
    // So it is for a transcript outlined from the start: its chunks are not read a second time.
    const outlinedFirst = chat((prompt) => (isOutline(prompt) ? outline(prompt) : 400));
    await expect(run(outlinedFirst.fetch, { segments: long() })).rejects.toMatchObject({
      detail: "接口返回 HTTP 400",
    });
    expect(outlinedFirst.prompts.filter(isOutline)).toHaveLength(
      Math.ceil(asSent(long()).length / 10_000),
    );
    // Providers that answer "too large" with 413 or 422 are understood as well.
    for (const status of [413, 422]) {
      const tooLarge = chat(status, (prompt) => (isOutline(prompt) ? outline(prompt) : writeUp));
      expect((await run(tooLarge.fetch, { segments })).markdown).toBe(withShortTimes(writeUp));
    }
    // Any other failure, or a transcript every model takes, fails as it is.
    const denied = chat(401);
    await expect(run(denied.fetch, { segments })).rejects.toMatchObject({
      code: "llm_auth_failed",
    });
    expect(denied.prompts).toHaveLength(1);
    const short = chat(400);
    await expect(run(short.fetch)).rejects.toMatchObject({ detail: "接口返回 HTTP 400" });
    expect(short.prompts).toHaveLength(1);
  });

  describe("outlines side by side", () => {
    /**
     * A provider that takes a moment over each request and notes how many were in flight when it
     * came in. `refuse` answers the n-th request (from 0) with that status instead.
     */
    function busy(refuse: Record<number, number> = {}) {
      const widths: number[] = [];
      let inFlight = 0;
      const answers = chat((prompt) => (isOutline(prompt) ? outline(prompt) : LONG_NOTES));
      const fetch = (async (input: string | URL, init?: RequestInit) => {
        const status = refuse[widths.length];
        widths.push(++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 3));
        inFlight--;
        return status === undefined ? answers.fetch(input, init) : new Response("{}", { status });
      }) as unknown as typeof globalThis.fetch;
      return { fetch, widths };
    }
    /** The widest the outlines ran once the first burst and its retries were over. */
    const later = (widths: readonly number[]) => Math.max(...widths.slice(6, -1));

    test("as many as allowed at a time", async () => {
      const { fetch, widths } = busy();
      await run(fetch, { segments: long(), concurrency: 4 });
      expect(Math.max(...widths)).toBe(4);
    });

    test("after a server error: back to full width once requests go through again", async () => {
      const { fetch, widths } = busy({ 0: 503 });
      await run(fetch, { segments: long(), concurrency: 4 });
      expect(later(widths)).toBe(4);
    });

    test("after a rate limit: back to half the width, however many were refused together", async () => {
      const refusals: Record<number, number>[] = [{ 0: 429 }, { 0: 429, 1: 429 }];
      for (const refuse of refusals) {
        const { fetch, widths } = busy(refuse);
        await run(fetch, { segments: long(), concurrency: 4 });
        expect(later(widths)).toBe(2);
      }
    });

    test("after a second rate limit at half the width: one at a time for the rest", async () => {
      const { fetch, widths } = busy({ 0: 429, 7: 429 });
      // Two hours in eleven chunks, as before lines were joined: the second limit comes at width 2.
      await run(fetch, { segments: transcript(3300, 7200), concurrency: 4 });
      expect(Math.max(...widths.slice(-4, -1))).toBe(1);
    });
  });

  test("a long transcript: outlines take progress to 60 unseen, the write-up goes on from there", async () => {
    // Two hours of talk: about 100 000 characters rendered, so it is read in chunks first.
    const segments = long();
    const writeUp = LONG_NOTES;
    const seen = watch();
    const { fetch, prompts } = chat((prompt) =>
      prompt.startsWith("视频标题")
        ? { thinking: "这一段讲了什么", notes: outline(prompt) }
        : { thinking: "把各段提纲串起来", notes: writeUp },
    );
    // Saved with the zero hour dropped: [00:20:00] → [20:00].
    expect(await run(fetch, { segments, ...seen })).toEqual({
      markdown: withShortTimes(writeUp),
      model: "deepseek-chat",
    });
    const outlines = prompts.filter((prompt) => prompt.startsWith("视频标题")).length;
    expect(outlines).toBeGreaterThan(1);
    const reading = seen.progress.slice(1, outlines + 1);
    expect(reading.at(-1)).toBe(60);
    expect(reading.every((percent, i) => percent > (reading[i - 1] ?? 0) && percent <= 60)).toBe(
      true,
    );
    expect(seen.events.findIndex((event) => "draft" in event)).toBeGreaterThan(outlines);
    // The draft shows the times as they are saved.
    expect(seen.drafts.every((draft) => withShortTimes(writeUp).startsWith(draft))).toBe(true);
    // Only the write-up's thinking is shown, and it holds progress where the outlines left it.
    expect(seen.thoughts.at(-1)).toBe("把各段提纲串起来");
    expect(seen.thoughts.every((thinking) => "把各段提纲串起来".startsWith(thinking))).toBe(true);
    const writing = seen.progress.slice(outlines + 1, -1);
    expect(writing.length).toBeGreaterThan(1);
    expect(writing.every((percent) => percent >= 60 && percent < 90)).toBe(true);
    expect(seen.progress.at(-1)).toBe(100);
  });

  test("a reasoning model's thinking is passed on in full as it grows, before the notes and never in them", async () => {
    const thinking = "先通读转录，找出主线。再按话题分三节，每节先讲结论。";
    const seen = watch();
    expect(await run(chat({ thinking, notes: good }).fetch, seen)).toEqual({
      markdown: good,
      model: "deepseek-chat",
    });
    expect(seen.thoughts.length).toBeGreaterThan(3);
    expect(growing(seen.thoughts)).toBe(true);
    expect(seen.thoughts.at(-1)).toBe(thinking);
    const firstDraft = seen.events.findIndex((event) => "draft" in event);
    const lastThought = seen.events.findLastIndex((event) => "thinking" in event);
    expect(lastThought).toBeLessThan(firstDraft);
    expect(growing(seen.drafts)).toBe(true);
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("progress: 0~4 while a short transcript's model thinks, rising with the thinking", async () => {
    const seen = watch();
    await run(chat({ thinking: "想".repeat(4_000), notes: good }).fetch, seen);
    const firstDraft = seen.events.findIndex((event) => "draft" in event);
    const thinking = seen.events
      .slice(1, firstDraft)
      .flatMap((event) => ("progress" in event ? [event.progress] : []));
    expect(thinking.length).toBeGreaterThan(100);
    expect(thinking.every((percent) => percent >= 0 && percent <= 4)).toBe(true);
    expect(thinking.at(-1)).toBeGreaterThan(3);
    expect(thinking.at(-1)).toBeGreaterThan(thinking[0] ?? 4);
  });

  test("a rewrite after the gate starts thinking and draft over", async () => {
    const short = "## 概览\n太短";
    const seen = watch();
    await run(
      chat({ thinking: "第一遍的思考", notes: short }, { thinking: "第二遍的思考", notes: good })
        .fetch,
      seen,
    );
    // The rewrite's first report brings its own thinking and empties the rejected draft.
    const restart = seen.events.findIndex(
      (event) => "thinking" in event && event.thinking.startsWith("第二"),
    );
    expect(seen.events[restart + 1]).toEqual({ draft: "" });
    expect(seen.drafts.slice(0, seen.drafts.indexOf("")).at(-1)).toBe(short);
    const later = seen.thoughts.slice(seen.thoughts.findIndex((t) => t.startsWith("第二")));
    expect(later.every((thinking) => "第二遍的思考".startsWith(thinking))).toBe(true);
    expect(later.at(-1)).toBe("第二遍的思考");
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("a revision passes on neither its thinking nor its notes", async () => {
    const seen = watch();
    expect(
      await run(
        chat({ thinking: "写的时候想", notes: crowded }, { thinking: "修改时想", notes: good })
          .fetch,
        seen,
      ),
    ).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(seen.thoughts.at(-1)).toBe("写的时候想");
    expect(seen.drafts.at(-1)).toBe(crowded);
  });
});

test("what the notes cost is one log line, also when the notes fail", async () => {
  const encoder = new TextEncoder();
  const fetch = (async () => {
    const events = [
      { choices: [{ delta: { content: "太短了" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 1_000, completion_tokens: 20 } },
    ];
    const lines = [
      ...events.map((event) => `data: ${JSON.stringify(event)}\n\n`),
      "data: [DONE]\n\n",
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof globalThis.fetch;
  const logged: string[] = [];
  const failed = await writeNotes(
    { fetch, userAgent: "test", concurrency: 2, pause: (_ms, at) => sleep(0, at) },
    { title: "测试视频", platform: "upload", sourceUrl: null, segments: transcript(50, 600) },
    { provider: "dashscope", baseUrl: null, model: "qwen3.8-max", apiKey: "sk-test" },
    new AbortController().signal,
    () => {},
    { log: (line) => logged.push(line) },
  ).then(
    () => null,
    (error: unknown) => error,
  );
  // Turned down by the gate twice: the write-up and its one rewrite were both billed.
  expect(failed).toMatchObject({ code: "llm_failed" });
  expect(logged).toEqual(["笔记用量：2 次请求，输入 2,000 Token，输出 40 Token（qwen3.8-max）"]);
});
