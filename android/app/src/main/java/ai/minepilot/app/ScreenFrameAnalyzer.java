package ai.minepilot.app;
import android.graphics.Bitmap;
import android.graphics.Color;
/** Deterministic frame telemetry only; not an object detector or AI model. */
final class ScreenFrameAnalyzer {
 static final class Result{
  final long frameNumber;final int width,height,meanLuma,sceneChange,framesPerSecond;final float rawMeanLuma;
  Result(long n,int w,int h,int l,int c,int fps,float raw){frameNumber=n;width=w;height=h;meanLuma=l;sceneChange=c;framesPerSecond=fps;rawMeanLuma=raw;}
 }
 private ScreenFrameAnalyzer(){}
 static Result analyze(Bitmap b,long number,float previous,long elapsed){
  int w=b.getWidth(),h=b.getHeight(),count=0;long total=0;
  for(int y=0;y<h;y+=8)for(int x=0;x<w;x+=8){int c=b.getPixel(x,y);total+=(int)(.2126*Color.red(c)+.7152*Color.green(c)+.0722*Color.blue(c));count++;}
  float mean=count==0?0f:(float)total/count;int change=previous<0?0:Math.min(255,Math.round(Math.abs(mean-previous)*4f));
  int fps=elapsed<=0?0:Math.min(2,(int)Math.round(1000f/elapsed));return new Result(number,w,h,Math.round(mean),change,fps,mean);
 }
}
