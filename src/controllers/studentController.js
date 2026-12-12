import { getDefaultPassword } from '../services/defaultPasswordService.js';
import mongoose from 'mongoose';
import { orgFilter, profileHasRole } from '../middleware/auth.js';
import { User, Profile, Student, Parent, StudentParent, Teacher, ClassModel, Organization } from '../models/index.js';
import { attachAvatarUrls } from '../utils/avatarMap.js';
import { sendStudentCredentials, sendParentCredentials } from '../services/emailService.js';
import { parsePagination } from '../utils/pagination.js';

async function syncStudentAuthAccount(studentDoc, updates = {}) {
  if (!studentDoc?.profile_id) return;

  const profile = await Profile.findById(studentDoc.profile_id);
  if (!profile) return;

  const user = await User.findById(profile.user_id);
  if (!user) return;

  const nextEmail = typeof updates.email === 'string' ? updates.email.toLowerCase().trim() : null;
  const nextFullName = typeof updates.full_name === 'string' ? updates.full_name.trim() : null;
  const nextPhone = updates.phone !== undefined ? updates.phone || null : undefined;

  if (nextEmail && nextEmail !== user.email) {
    const existingUser = await User.findOne({ email: nextEmail, _id: { $ne: user._id } });
    if (existingUser) {
      const err = new Error('User account with this email already exists');
      err.statusCode = 409;
      throw err;
    }
    user.email = nextEmail;
  }

  if (updates.password) {
    user.password = updates.password;
  }

  if (nextFullName) {
    profile.full_name = nextFullName;
  }

  if (nextPhone !== undefined) {
    profile.phone = nextPhone;
  }

  if (nextEmail) {
    profile.email = nextEmail;
  }

  await user.save();
  await profile.save();
}


export async function getStudents(req, res, next) {
  try {
    const pagination = parsePagination(req.query);

    if (!pagination) {
      return res.status(400).json({
        success: false,
        error: 'page must be a positive integer and limit must be an integer between 1 and 100',
      });
    }

    const profile = req.profile;
    let filter = orgFilter(profile);

    if (profile.role === 'parent') {
      const parent = await Parent.findOne({
        $or: [
          { profile_id: new mongoose.Types.ObjectId(profile.id) },
          { email: profile.email?.toLowerCase().trim() },
        ],
      });

      const links = parent
        ? await StudentParent.find({ parent_id: parent._id }).select('student_id')
        : [];

      const ids = links.map((l) => l.student_id);
      filter = { ...filter, _id: { $in: ids } };

    } else if (profile.role === 'student') {
      filter = {
        ...filter,
        profile_id: new mongoose.Types.ObjectId(profile.id),
      };

    } else if (profile.role === 'teacher') {
      const teacher = await Teacher.findOne({
        profile_id: new mongoose.Types.ObjectId(profile.id),
      });

      if (teacher) {
        const classes = await ClassModel.find({
          $or: [
            { teacher_id: teacher._id },
            { teachers: teacher._id },
          ],
        }).select('grade section');

        if (classes.length) {
          const classConditions = classes.map((c) => ({
            class_grade: c.grade,
            section: c.section,
          }));

          filter = {
            ...filter,
            $or: [
              { teacher_id: teacher._id },
              ...classConditions,
            ],
          };
        }
      }
    }

    // Student query with role-based PAN access
    const studentQuery = Student.find(filter);

    if (profileHasRole(profile, ['admin', 'super_admin'])) {
      studentQuery.select('+pan_number');
    }

    // Pagination and total count
    const [rows, total] = await Promise.all([
      studentQuery
        .populate('teacher_id', 'full_name')
        .sort({ created_at: -1, _id: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),

      Student.countDocuments(filter),
    ]);

    // Parent mapping
    const ids = rows.map((s) => s._id);
    const parentMap = {};

    if (ids.length) {
      const links = await StudentParent.find({
        student_id: { $in: ids },
      }).populate('parent_id', 'full_name');

      links.forEach((l) => {
        if (l.parent_id) {
          parentMap[l.student_id.toString()] = l.parent_id.full_name;
        }
      });
    }

    // Format response
    const data = rows.map((s) => {
      const json = s.toJSON();

      return {
        ...json,
        name: s.full_name,
        class: s.class_grade
          ? (s.section ? `${s.class_grade}-${s.section}` : s.class_grade)
          : '',
        teacher_id: s.teacher_id?._id?.toString?.() || json.teacher_id,
        teacher_name: s.teacher_id?.full_name || null,
        parent_name: parentMap[s._id.toString()] || null,
      };
    });

    return res.json({
      data: await attachAvatarUrls(data),
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        total,
        totalPages: Math.ceil(total / pagination.limit),
      },
    });

  } catch (err) {
    return next(err);
  }
}


export async function getStudentById(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid student ID' });
    }

    const query = Student.findById(id).populate('teacher_id', 'full_name');
    if (profileHasRole(req.profile, ['admin', 'super_admin'])) query.select('+pan_number');
    const student = await query;
    if (!student) {
      return res.status(404).json({ success: false, error: 'Student not found' });
    }

    const profile = req.profile;

    // Check organization isolation
    if (
      profile.role !== 'super_admin' &&
      student.organization_id.toString() !== profile.organization_id?.toString()
    ) {
      return res.status(403).json({ success: false, error: 'Forbidden: Access denied to other organization data' });
    }

    // Resource-level security: Student can only access self
    if (profile.role === 'student') {
      if (student.profile_id?.toString() !== profile.id?.toString()) {
        return res.status(403).json({ success: false, error: 'Forbidden: Cannot access other student profiles' });
      }
    }

    // Resource-level security: Parent can only access linked children
    if (profile.role === 'parent') {
      const parent = await Parent.findOne({
        $or: [
          { profile_id: new mongoose.Types.ObjectId(profile.id) },
          { email: profile.email?.toLowerCase().trim() },
        ],
      });
      if (!parent) {
        return res.status(403).json({ success: false, error: 'Forbidden: Parent profile not found' });
      }
      const linked = await StudentParent.findOne({ student_id: student._id, parent_id: parent._id });
      if (!linked) {
        return res.status(403).json({ success: false, error: 'Forbidden: You can only access your own children' });
      }
    }

    const parentLink = await StudentParent.findOne({ student_id: student._id }).populate('parent_id', 'full_name email phone');
    const json = student.toJSON();

    const [enriched] = await attachAvatarUrls([
      {
        ...json,
        name: student.full_name,
        class: student.class_grade ? (student.section ? `${student.class_grade}-${student.section}` : student.class_grade) : '',
        teacher_id: student.teacher_id?._id?.toString?.() || json.teacher_id,
        teacher_name: student.teacher_id?.full_name || null,
        parent: parentLink?.parent_id ? parentLink.parent_id.toJSON() : null,
        parent_name: parentLink?.parent_id?.full_name || null,
      },
    ]);

    return res.json(enriched);
  } catch (err) {
    return next(err);
  }
}

export async function createStudent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden: Admin access required' });
    }

    const b = req.body || {};
    if (!b.full_name || !b.admission_no) {
      return res.status(400).json({ success: false, error: 'full_name and admission_no required' });
    }

    const orgId = req.profile.role === 'super_admin' ? b.organization_id || req.profile.organization_id : req.profile.organization_id;
    if (!orgId) return res.status(400).json({ success: false, error: 'organization_id required' });

    const studentEmail = b.email ? b.email.toLowerCase().trim() : null;
    if (!studentEmail) {
      return res.status(400).json({ success: false, error: 'student email is required for student login account' });
    }

    const existing = await Student.findOne({ organization_id: orgId, admission_no: b.admission_no });
    if (existing) {
      return res.status(409).json({ success: false, error: 'Admission number already exists in this organization' });
    }

    const existingStudentUser = await User.findOne({ email: studentEmail });
    if (existingStudentUser) {
      return res.status(409).json({ success: false, error: `User account with email "${studentEmail}" already exists` });
    }

    const orgDoc = await Organization.findById(orgId);
    const schoolName = orgDoc?.name || 'EduCore School';
    const studentTempPassword = await getDefaultPassword(orgId);

    const resetUrl = `${process.env.FRONTEND_URL || 'https://educore-school-erp-1ha7.arcada.app'}/login?reset=true`;

    let parentId = b.parent_id || null;
    let parentEmail = null;
    let parentFullName = null;
    let parentPhone = null;
    let isParentCreated = false;
    let parentTempPassword = null;

    if (b.parent) {
      if (!b.parent.full_name?.trim() || !b.parent.email?.trim()) {
        return res.status(400).json({ success: false, error: 'parent.full_name and parent.email are required' });
      }

      parentEmail = b.parent.email.toLowerCase().trim();
      parentFullName = b.parent.full_name.trim();
      parentPhone = b.parent.phone?.trim() || null;

      const parentDoc = await Parent.findOne({ organization_id: orgId, email: parentEmail });
      if (parentDoc) {
        parentId = parentDoc._id;
      } else {
        let parentUser = await User.findOne({ email: parentEmail });
        let parentProfile = null;

        if (parentUser) {
          parentProfile = await Profile.findOne({ user_id: parentUser._id });
          if (
            parentProfile &&
            (parentProfile.role !== 'parent' || parentProfile.organization_id?.toString() !== orgId.toString())
          ) {
            return res.status(409).json({
              success: false,
              error: 'This email is already associated with an account outside this school.',
            });
          }
        } else {
          parentTempPassword = await getDefaultPassword(orgId);
          parentUser = await User.create({
            email: parentEmail,
            password: parentTempPassword,
          });
        }

        if (!parentProfile) {
          parentProfile = await Profile.create({
            user_id: parentUser._id,
            email: parentEmail,
            full_name: parentFullName,
            role: 'parent',
            organization_id: orgId,
            phone: parentPhone,
          });
        }

        const newParent = await Parent.create({
          organization_id: orgId,
          profile_id: parentProfile._id,
          full_name: parentFullName,
          email: parentEmail,
          phone: parentPhone,
          occupation: b.parent.occupation?.trim() || null,
          address: b.parent.address?.trim() || null,
        });

        parentId = newParent._id;
        isParentCreated = true;
      }
    }

    const studentUser = await User.create({
      email: studentEmail,
      password: studentTempPassword,
    });

    const studentProfile = await Profile.create({
      user_id: studentUser._id,
      email: studentEmail,
      full_name: b.full_name.trim(),
      role: 'student',
      organization_id: orgId,
      phone: b.phone?.trim() || null,
    });

    const student = await Student.create({
      organization_id: orgId,
      profile_id: studentProfile._id,
      full_name: b.full_name.trim(),
      admission_no: b.admission_no,
      email: studentEmail,
      roll_no: b.roll_no || null,
      class_grade: b.class_grade ? String(b.class_grade).trim() : '',
      section: b.section || null,
      gender: b.gender || null,
      dob: b.dob ? new Date(b.dob) : null,
      phone: b.phone || null,
      address: b.address || null,
      pan_number: b.pan_number == null ? null : String(b.pan_number).trim() || null,
      teacher_id: b.teacher_id || null,
      status: b.status || 'Active',
    });

    if (parentId) {
      await StudentParent.create({
        student_id: student._id,
        parent_id: parentId,
      });
    }

    await sendStudentCredentials({
      email: studentEmail,
      fullName: b.full_name.trim(),
      temporaryPassword: studentTempPassword,
      schoolName,
    });

    if (isParentCreated && parentEmail && parentFullName && parentTempPassword) {
      await sendParentCredentials({
        email: parentEmail,
        fullName: parentFullName,
        studentName: b.full_name.trim(),
        temporaryPassword: parentTempPassword,
        schoolName,
      });
    }

    const parent = parentId ? await Parent.findById(parentId) : null;

    return res.status(201).json({
      success: true,
      ok: true,
      student: student.toJSON(),
      parent: parent?.toJSON() || null,
      parent_id: parentId ? parentId.toString() : null,
      message: 'Student and parent accounts created. Login credentials have been sent to their emails.',
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateStudent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const id = req.params.id || req.body?.id;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Valid student ID required' });
    }

    const filter = { _id: id, ...orgFilter(req.profile) };
    const { id: _ignored, password, ...updateData } = req.body || {};
    if (updateData.email) {
      updateData.email = updateData.email.toLowerCase().trim();
    }
    if (updateData.full_name) {
      updateData.full_name = updateData.full_name.trim();
    }
    if (updateData.phone !== undefined) {
      updateData.phone = updateData.phone || null;
    }
    if (updateData.pan_number !== undefined) {
      updateData.pan_number = updateData.pan_number == null ? null : String(updateData.pan_number).trim() || null;
    }

    const student = await Student.findOne(filter);
    if (!student) return res.status(404).json({ success: false, error: 'Student not found' });

    try {
      await syncStudentAuthAccount(student, { ...updateData, password });
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.message || 'Could not update student login account' });
    }

    const updated = await Student.findOneAndUpdate(filter, updateData, { new: true });
    if (!updated) return res.status(404).json({ success: false, error: 'Student not found' });

    return res.json(updated.toJSON());
  } catch (err) {
    return next(err);
  }
}

export async function deleteStudent(req, res, next) {
  try {
    if (!profileHasRole(req.profile, ['admin', 'super_admin'])) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }

    const id = req.params.id || req.body?.id;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Valid student ID required' });
    }

    const deleted = await Student.findOneAndDelete({ _id: id, ...orgFilter(req.profile) });
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Student not found' });
    }

    await StudentParent.deleteMany({ student_id: id });
    return res.json({ ok: true, success: true, message: 'Student deleted successfully' });
  } catch (err) {
    return next(err);
  }
}

export default {
  getStudents,
  getStudentById,
  createStudent,
  updateStudent,
  deleteStudent,
};
