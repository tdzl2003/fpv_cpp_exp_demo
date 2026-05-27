#pragma once

#include <emscripten/emscripten.h>
#include <sstream>
#include <string>
#include <iostream>

extern "C" {
EM_JS(void, fpv_js_set_camera, (double x, double y), {
  Module.fpvApi.setCamera(x, y);
});

EM_JS(void, fpv_js_draw_background, (), {
  Module.fpvApi.drawBackground();
});

EM_JS(void, fpv_js_draw_drone, (double x, double y, double angleRad), {
  Module.fpvApi.drawDrone(x, y, angleRad);
});

EM_JS(void, fpv_js_draw_vector, (double x, double y, double vx, double vy), {
  Module.fpvApi.drawVector(x, y, vx, vy);
});

EM_JS(void, fpv_js_cout_append, (const char* text), {
  Module.fpvApi.appendHudText(UTF8ToString(text));
});
}

inline void setCamera(double x, double y) {
  fpv_js_set_camera(x, y);
}

inline void drawBackground() {
  fpv_js_draw_background();
}

inline void drawDrone(double x, double y, double angleRad) {
  fpv_js_draw_drone(x, y, angleRad);
}

inline void drawVector(double x, double y, double vx, double vy) {
  fpv_js_draw_vector(x, y, vx, vy);
}

class FpvCout {
public:
  template <typename T>
  FpvCout& operator<<(const T& value) {
    stream_ << value;
    flush();
    return *this;
  }

  FpvCout& operator<<(std::ostream& (*manipulator)(std::ostream&)) {
    manipulator(stream_);
    flush();
    return *this;
  }

  FpvCout& operator<<(std::ios_base& (*manipulator)(std::ios_base&)) {
    manipulator(stream_);
    return *this;
  }

private:
  void flush() {
    const std::string text = stream_.str();
    if (!text.empty()) {
      fpv_js_cout_append(text.c_str());
      stream_.str("");
    }
  }

  std::ostringstream stream_;
};

inline FpvCout cout;


using std::endl;
