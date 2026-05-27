// @title 空白项目
#include <cmath>
#include <iomanip>

void reset() {
}

void tick(double dt) {
}

void draw() {
  setCamera(0, 0);
  drawBackground();
  drawDrone(0, 0, 0);
  drawVector(0, 0, 0, 1);

  cout << "Hello, world" << std::endl;
}
