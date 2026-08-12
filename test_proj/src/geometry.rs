//! Geometry module: temel geometrik yapılar ve işlemler.

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    /// Yeni bir `Point` oluşturur.
    pub fn new(x: f64, y: f64) -> Self {
        Point { x, y }
    }

    /// İki nokta arasındaki Öklid mesafesini hesaplar.
    pub fn distance(&self, other: &Point) -> f64 {
        let dx = self.x - other.x;
        let dy = self.y - other.y;
        (dx * dx + dy * dy).sqrt()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distance_to_self_is_zero() {
        let p = Point::new(2.5, -3.7);
        assert_eq!(p.distance(&p), 0.0);
    }

    #[test]
    fn distance_between_known_points() {
        let a = Point::new(0.0, 0.0);
        let b = Point::new(3.0, 4.0);
        assert_eq!(a.distance(&b), 5.0);
    }

    #[test]
    fn distance_is_symmetric() {
        let a = Point::new(1.0, 2.0);
        let b = Point::new(-4.0, 6.0);
        assert_eq!(a.distance(&b), b.distance(&a));
    }
}
