"""A1 真实链路夹具；先运行隔离 harness/seed.py。仅允许 /tmp 独立目录。"""
import argparse, os, sys, subprocess, time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--harness',required=True);args=p.parse_args()
h=Path(args.harness).resolve()
if not h.is_relative_to(Path('/tmp').resolve()) or not (h/'repo/videotranscriber').is_dir():p.error('只允许隔离harness')
os.environ['VIDEO_TRANSCRIBER_DATA_DIR']=str(h/'data');sys.path.insert(0,str(h/'repo'))
from videotranscriber.infrastructure import storage
owner=storage.get_user_by_email('member-active-2@example.test')['id']
for name,n,has_notes in [('a1-short',18,False),('a1-notes',18,True),('a1-long',210,False)]:
 if storage.get_task(name):storage.delete_task(name)
 media=h/'data/uploads'/f'{name}-{time.time_ns()}.mp4';media.parent.mkdir(parents=True,exist_ok=True)
 subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=gray:s=320x180:r=1','-t','12','-c:v','libx264','-pix_fmt','yuv420p',str(media)],check=True)
 text='理解系统需要先分析目标和约束，然后用实验验证关键假设。比较方案时记录证据和取舍，确保结论可复查。'
 segments=[{'start':i*1.2,'end':(i+1)*1.2,'text':f'第{i+1}段。'+text*(3 if n>100 else 1)} for i in range(n)]
 notes='# 系统学习笔记\n\n## 内容总结\n围绕目标、约束与证据组织阅读，形成可以验证的行动。\n'+''.join(f'\n## 主题 {i}\n### 证据 {i}\n这里记录第{i}个重要观点，需要结合上下文确认适用边界。[00:05]\n' for i in range(1,17)) if has_notes else ''
 storage.create_task({'id':name,'owner_id':owner,'title':name,'source_type':'upload','source':name+'.mp4','media_path':str(media),'status':'success','progress':100,'stage':'已完成','duration':n*1.2,'language':'zh','completed_at':storage.now_iso(),'segments':segments,'summary_md':notes,'chapters':[{'title':'内容概览','start':0,'end':n*1.2,'summary':'目标、约束与证据'}]})
thread=None
for i in range(8):
 turn=storage.append_chat_turn(thread_id=thread,task_id='a1-notes',owner_id=owner,title='滚动位置验证',user_content=f'历史问题 {i}',assistant_content=('先分析目标和约束，再比较证据和适用边界。'*15),expected_content_revision=storage.get_task('a1-notes')['content_revision'])
 if turn['status']!='ok':raise RuntimeError(turn['status'])
 thread=turn['thread']['id']
print('A1: short / notes / long seeds ready')
