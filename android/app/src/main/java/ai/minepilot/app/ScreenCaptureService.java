package ai.minepilot.app;
import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.*;
import android.media.*;
import android.media.projection.*;
import android.os.*;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import java.nio.ByteBuffer;
/** In-memory throttled MediaProjection pipeline. No storage, network or AI API. */
public final class ScreenCaptureService extends Service {
 public static final String ACTION_START="ai.minepilot.screen.START",ACTION_STOP="ai.minepilot.screen.STOP";
 static final String EXTRA_RESULT_CODE="projection_result_code",EXTRA_RESULT_DATA="projection_result_data";
 private static final String CHANNEL="minepilot_screen_capture";private static final int NOTIFICATION_ID=7402;private static final long FRAME_INTERVAL=500L;
 private final IBinder binder=new LocalBinder();private HandlerThread thread;private Handler worker;private MediaProjection projection;private VirtualDisplay display;private ImageReader reader;private Listener listener;
 private long lastFrameAt,frameCount;private int width,height;private float previousLuma=-1f;private boolean stopping;
 public interface Listener{void onFrame(Bitmap b,ScreenFrameAnalyzer.Result r);void onCaptureState(String s);}
 public final class LocalBinder extends Binder{public ScreenCaptureService getService(){return ScreenCaptureService.this;}}
 @Override public void onCreate(){super.onCreate();thread=new HandlerThread("minepilot-screen-frames");thread.start();worker=new Handler(thread.getLooper());createChannel();}
 @Override public IBinder onBind(Intent i){return binder;}
 public void setListener(Listener l){listener=l;if(l!=null)l.onCaptureState(projection==null?"Capture stopped. Grant Android screen-sharing permission to begin.":"Screen capture active · frames stay on device");}
 @Override public int onStartCommand(Intent i,int flags,int id){
  if(i==null||ACTION_STOP.equals(i.getAction())){stopCapture();stopSelf();return START_NOT_STICKY;}
  if(!ACTION_START.equals(i.getAction()))return START_NOT_STICKY;
  Notification n=notification();if(Build.VERSION.SDK_INT>=29)startForeground(NOTIFICATION_ID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);else startForeground(NOTIFICATION_ID,n);
  int code=i.getIntExtra(EXTRA_RESULT_CODE,0);Intent data=i.getParcelableExtra(EXTRA_RESULT_DATA);
  if(data==null||code==0){notifyState("Missing Android screen-capture consent.");stopSelf();return START_NOT_STICKY;}
  try{MediaProjectionManager m=(MediaProjectionManager)getSystemService(MEDIA_PROJECTION_SERVICE);projection=m.getMediaProjection(code,data);if(projection==null)throw new IllegalStateException("MediaProjection unavailable");
   projection.registerCallback(new MediaProjection.Callback(){@Override public void onStop(){worker.post(()->{stopCapture();notifyState("Android screen sharing ended.");stopSelf();});}},worker);
   startDisplay();notifyState("Screen capture active · local-only · max 2 fps");
  }catch(SecurityException|IllegalStateException e){notifyState("Screen capture failed safely: "+e.getClass().getSimpleName());stopCapture();stopSelf();}
  return START_NOT_STICKY;
 }
 private void startDisplay(){
  DisplayMetrics m=new DisplayMetrics();((WindowManager)getSystemService(WINDOW_SERVICE)).getDefaultDisplay().getRealMetrics(m);
  float scale=Math.min(1f,960f/Math.max(m.widthPixels,m.heightPixels));width=Math.max(1,Math.round(m.widthPixels*scale));height=Math.max(1,Math.round(m.heightPixels*scale));
  reader=ImageReader.newInstance(width,height,PixelFormat.RGBA_8888,2);reader.setOnImageAvailableListener(this::consume,worker);
  display=projection.createVirtualDisplay("MinePilot-Minecraft-Screen",width,height,m.densityDpi,DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,reader.getSurface(),null,worker);
  if(display==null)throw new IllegalStateException("Virtual display unavailable");
 }
 private void consume(ImageReader src){
  Image image=null;try{image=src.acquireLatestImage();if(image==null)return;long now=SystemClock.elapsedRealtime();if(now-lastFrameAt<FRAME_INTERVAL)return;
   long elapsed=lastFrameAt==0?FRAME_INTERVAL:now-lastFrameAt;lastFrameAt=now;Image.Plane p=image.getPlanes()[0];ByteBuffer buf=p.getBuffer();int stride=p.getRowStride()/p.getPixelStride();
   Bitmap padded=Bitmap.createBitmap(stride,height,Bitmap.Config.ARGB_8888);buf.rewind();padded.copyPixelsFromBuffer(buf);
   Bitmap frame=stride==width?padded:Bitmap.createBitmap(padded,0,0,width,height);if(frame!=padded)padded.recycle();
   ScreenFrameAnalyzer.Result r=ScreenFrameAnalyzer.analyze(frame,++frameCount,previousLuma,elapsed);previousLuma=r.rawMeanLuma;
   Listener l=listener;if(l!=null)l.onFrame(frame,r);else frame.recycle();
  }catch(RuntimeException e){notifyState("A screen frame was skipped safely.");}finally{if(image!=null)image.close();}
 }
 private void notifyState(String s){Listener l=listener;if(l!=null)l.onCaptureState(s);}
 private Notification notification(){
  PendingIntent stop=PendingIntent.getService(this,7403,new Intent(this,ScreenCaptureService.class).setAction(ACTION_STOP),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
  Notification.Builder b=Build.VERSION.SDK_INT>=26?new Notification.Builder(this,CHANNEL):new Notification.Builder(this);
  return b.setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("MinePilot screen perception").setContentText("Local screen capture active").setOngoing(true).addAction(new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this,android.R.drawable.ic_media_pause),"Stop",stop).build()).build();
 }
 private void createChannel(){if(Build.VERSION.SDK_INT>=26)getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL,"MinePilot screen capture",NotificationManager.IMPORTANCE_LOW));}
 private void stopCapture(){if(stopping)return;stopping=true;if(reader!=null){reader.setOnImageAvailableListener(null,null);reader.close();reader=null;}if(display!=null){display.release();display=null;}if(projection!=null){try{projection.stop();}catch(RuntimeException ignored){}projection=null;}previousLuma=-1f;lastFrameAt=0;if(Build.VERSION.SDK_INT>=24)stopForeground(STOP_FOREGROUND_REMOVE);else stopForeground(true);stopping=false;}
 @Override public void onDestroy(){stopCapture();if(thread!=null)thread.quitSafely();super.onDestroy();}
}
